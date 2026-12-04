import { Hono } from 'hono'
import { decimal, Money } from '../../../../lib/money'
import type { Environment } from '../../../../config/worker_types'
import { familyCurrency, familyTimeZone, InputError, minimumEntryDate } from '../../../models/application_record'
import { deleteEntry, queryEntries, saveTransaction, serializeTransaction, transactionDetail, transactionEntryId } from '../../../models/ledger'
import { autoMatchTransfer } from '../../../models/transfer/matcher'
import { form, type AppContext } from '../../application_controller'
import { apiAmount, apiDate, apiPageParams, apiScalarQuery, blankApiValue } from './request_params'

export const transactionsApi = new Hono<Environment>()
const createFields = ['account_id','date','amount','name','description','notes','currency','category_id','merchant_id','nature','tag_ids']
const updateFields = createFields.filter((field)=>field!=='account_id'&&field!=='currency')

function queryTransactionParams(c:AppContext,fields:string[]) {
  const query=new URL(c.req.url).searchParams
  if (![...query.keys()].some((key)=>key==='transaction'||key.startsWith('transaction['))) return undefined
  const result:Record<string,unknown>={}
  for (const field of fields) {
    const values=query.getAll(`transaction[${field}]${field==='tag_ids'?'[]':''}`)
    if (values.length) result[field]=field==='tag_ids'?values:values.at(-1)
  }
  return result
}

async function jsonBody(c:AppContext) {
  const limit=128_000
  if (Number(c.req.header('content-length')??0)>limit) throw new InputError('Request is too large.',413)
  const text=await c.req.text()
  if (new TextEncoder().encode(text).length>limit) throw new InputError('Request is too large.',413)
  if (!text.trim()) return {}
  let body:unknown
  try { body=JSON.parse(text) } catch { throw new InputError('Invalid JSON.',400) }
  if (!body||typeof body!=='object'||Array.isArray(body)) throw new InputError('JSON body must be an object.',400)
  return body as Record<string,unknown>
}

transactionsApi.get('/api/v1/transactions',async(c)=>{
  const multiple = c.req.queries()
  const query = apiScalarQuery(multiple)
  const {page,perPage} = apiPageParams(query)
  query.page = String(page)
  query.per_page = String(perPage)
  for (const key of ['start_date','end_date']) {
    if (blankApiValue(query[key])) delete query[key]
    else {
      const parsed = apiDate(query[key])
      if (!parsed) return c.json({error:'internal_server_error',message:'Error: invalid date'},500)
      query[key] = parsed
    }
  }
  try {
    for (const [key,rounding] of [['min_amount',Money.ROUND_CEIL],['max_amount',Money.ROUND_FLOOR]] as const) {
      if (blankApiValue(query[key])) delete query[key]
      else query[key]=decimal(apiAmount(query[key]).toDecimalPlaces(4,rounding).toFixed(),'Amount filter').toFixed()
    }
  } catch (error) {
    if (!(error instanceof InputError)) throw error
    return c.json({error:'bad_request',message:error.message},400)
  }
  const arrays:Record<string,string[]> = {}
  for (const key of ['account_id','category_id','merchant_id'] as const) {
    if (multiple[`${key}[]`]?.length) {
      arrays[key] = multiple[`${key}[]`]
      delete query[key]
    }
    if (blankApiValue(query[key])) delete query[key]
  }
  for (const key of ['account_ids','category_ids','merchant_ids','tag_ids']) {
    const items = multiple[`${key}[]`] ?? (blankApiValue(query[key])?[]:[query[key]])
    if (items.length) arrays[key] = items
    delete query[key]
  }
  const result = await queryEntries(c.env.DB,query,arrays,false,{apiFilters:true,lastPageOnOverflow:true,familyId:c.get('apiFamilyId')})
  // Rails eager-loads only the tags selected by its join when a tag filter is present.
  const matchingTags = arrays.tag_ids && new Set(arrays.tag_ids)
  return c.json({transactions:result.entries.map((entry)=>serializeTransaction(entry,matchingTags)),pagination:result.pagination})
})

async function loadTransaction(c:AppContext,id:string,idIsEntry=false) {
  const familyId=c.get('apiFamilyId')
  const entryId=idIsEntry?id:await transactionEntryId(c.env.DB,id,familyId)
  const entry = await transactionDetail(c.env.DB,entryId,familyId)
  if (entry.kind!=='transaction'&&entry.kind!=='transfer') throw new InputError('Transaction not found',404)
  return entry
}

transactionsApi.get('/api/v1/transactions/:id',async(c)=>c.json(serializeTransaction(await loadTransaction(c,c.req.param('id')))))

async function transactionParams(c:AppContext,fields:string[]) {
  let input:Record<string,unknown>
  const contentType = c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase()
  const missing = 'Required parameters are missing or invalid'
  const queryInput=queryTransactionParams(c,fields)
  if (contentType==='application/x-www-form-urlencoded' || contentType==='multipart/form-data') {
    const data = await form(c)
    if (queryInput) input=queryInput
    else {
      if (!Object.keys(data).some((key)=>key.startsWith('transaction['))) throw new InputError(missing,400)
      input = {}
      for (const field of fields) {
        const value = data[`transaction[${field}]${field==='tag_ids'?'[]':''}`]
        input[field] = field==='tag_ids' ? (typeof value==='string'?[value]:value) : (Array.isArray(value)?value.at(-1):value)
      }
    }
  } else {
    const body=await jsonBody(c)
    if (queryInput) input=queryInput
    else {
      const {transaction}=body
      if (!transaction || typeof transaction!=='object' || Array.isArray(transaction)) throw new InputError(missing,400)
      input=transaction as Record<string,unknown>
    }
  }
  return Object.fromEntries(fields.flatMap<[string,unknown]>((field)=>{
    const value = input[field]
    if (field==='tag_ids') return Array.isArray(value)?[[field,value]]:[]
    return typeof value==='string'||typeof value==='number'||typeof value==='boolean'?[[field,value]]:[]
  }))
}

async function validateEntry(c:AppContext,data:Record<string,unknown>,creating:boolean) {
  const errors: string[] = []
  const hasDate = creating || data.date!==undefined
  const parsedDate = hasDate?apiDate(data.date):undefined
  const rawName = data.name===undefined||data.name===false ? data.description : data.name
  const name = rawName===undefined?undefined:entryString(rawName)
  if (hasDate && !parsedDate) errors.push("Date can't be blank")
  if ((creating||name!==undefined) && blankApiValue(name)) errors.push("Name can't be blank")
  if (creating && data.currency!==undefined && data.currency!==false && blankApiValue(data.currency)) errors.push("Currency can't be blank")
  if (parsedDate) {
    const minimum = minimumEntryDate(await familyTimeZone(c.env.DB))
    if (parsedDate<=minimum) errors.push(`Date must be greater than ${minimum}`)
    data.date = parsedDate
  }
  if (name===undefined) delete data.name
  else data.name = name
  delete data.description
  if (data.notes!==undefined) data.notes = entryString(data.notes)
  return errors
}

function entryString(value:unknown) {
  return typeof value==='boolean' ? (value?'t':'f') : String(value)
}

function invalidTransaction(c:AppContext,creating:boolean,errors:string[]) {
  return c.json({error:'validation_failed',message:`Transaction could not be ${creating?'created':'updated'}`,errors},422)
}

transactionsApi.post('/api/v1/transactions',async(c)=>{
  const data = await transactionParams(c,createFields)
  if (typeof data.account_id!=='string'||!data.account_id.trim()) {
    return c.json({error:'validation_failed',message:'Account ID is required',errors:['Account ID is required']},422)
  }
  const errors = await validateEntry(c,data,true)
  if (errors.length) return invalidTransaction(c,true,errors)
  const db = c.env.DB
  const familyId = c.get('apiFamilyId')
  let id:string
  try {
    id = await saveTransaction(db,{...data,amount:apiAmount(data.amount).toFixed(),currency:data.currency===false||data.currency===undefined
      ? await familyCurrency(db) : data.currency},undefined,{familyId,preserveText:true,queue:c.env.JOBS})
  } catch (error) {
    if (error instanceof InputError && error.status===404)
      return c.json({error:'internal_server_error',message:`Error: Couldn't find Account with 'id'=${String(data.account_id)}`},500)
    if (!(error instanceof InputError) || error.status!==422) throw error
    return invalidTransaction(c,true,[error.message])
  }
  await autoMatchTransfer(db,id)
  return c.json(serializeTransaction(await loadTransaction(c,id,true)),201)
})

transactionsApi.on(['PUT','PATCH'],'/api/v1/transactions/:id',async(c)=>{
  const db = c.env.DB
  const familyId = c.get('apiFamilyId')
  const entryId = await transactionEntryId(db,c.req.param('id'),familyId)
  const data = await transactionParams(c,updateFields)
  const errors = await validateEntry(c,data,false)
  if (errors.length) return invalidTransaction(c,false,errors)
  if (blankApiValue(data.amount)) {
    delete data.amount
    delete data.nature
  }
  for (const field of ['category_id','merchant_id','tag_ids']) if (blankApiValue(data[field])) delete data[field]
  try {
    if (data.amount!==undefined) data.amount = apiAmount(data.amount).toFixed()
    await saveTransaction(db,data,entryId,{allowTransfer:true,familyId,preserveText:true,queue:c.env.JOBS})
  } catch (error) {
    if (!(error instanceof InputError) || error.status!==422) throw error
    return invalidTransaction(c,false,[error.message])
  }
  await autoMatchTransfer(db,entryId)
  return c.json(serializeTransaction(await loadTransaction(c,entryId,true)))
})

transactionsApi.delete('/api/v1/transactions/:id',async(c)=>{
  const entry = await loadTransaction(c,c.req.param('id'))
  await deleteEntry(c.env.DB,entry.id,c.env.JOBS)
  return c.json({message:'Transaction deleted successfully'})
})
