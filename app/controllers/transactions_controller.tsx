import { Hono, type Context } from 'hono'
import { autoMatchTransfer } from '../models/transfer/matcher'
import { currency } from '../../lib/money'
import { ActivityEntry } from '../components/UI/account/activity_entry'
import { TransactionsIndex } from '../views/transactions/index'
import { TransactionCalendarDayPanel } from '../views/transactions/_calendar'
import { NewTransaction } from '../views/transactions/new'
import { entryDate, familyCurrency, familyToday, familyTimeZone, first, InputError, minimumEntryDate, sql } from '../models/application_record'
import { backPath, form, noticePath, redirect, render, type AppContext } from './application_controller'
import { assignedMerchants, bulkTransactions, changeTransactionAccount, choices, deleteEntry, queryEntries, saveTransaction,
  transactionAccountChoices, transactionAccountEntry, transactionDetail, type Merchant, type Tag } from '../models/ledger'
import type { Environment } from '../../config/worker_types'
import { Notice } from '../views/layouts/application'
import { TransactionAccountModal, TransactionShow, transactionErrorId, type TransactionDraft } from '../views/transactions/show'
import { entryUrl, TransactionRow, type TransactionListItem } from '../views/transactions/_table'
import { TransactionHeader } from '../views/transactions/_header'
import { TransactionCategory, transactionCategoryEditable } from '../views/transactions/_transaction_category'
import { CategoryRuleCTA, type RulePrompt } from '../views/rules/_category_rule_cta'
import { hasCategoryRule } from '../models/rule'
import { transactionCalendar } from '../models/transaction/calendar'
import { transactionPageFromParams, transactionPageParams, type TransactionPage } from '../models/transaction/search_params'
import { redirectToTransactionCalendar } from './transactions/calendar_navigation'
import { transactionEntryParams } from './transactions/entry_params'

export const transactionRoutes = new Hono<Environment>()

async function storeTransactionPage(c: Context<Environment>, page: TransactionPage) {
  await sql(c.env.DB, `UPDATE sessions SET settings=json_set(settings,'$.prev_transaction_page_params',json(?)) WHERE digest=?`,
    JSON.stringify(page), c.get('sessionDigest')).run()
}

const stream = 'text/vnd.turbo-stream.html'
const streamHeaders = { 'Content-Type': stream+'; charset=UTF-8', Vary:'Accept, Turbo-Frame' }
const wantsStream = (c:AppContext)=>c.req.header('Accept')?.includes(stream)

async function categoryRulePrompt(c:AppContext,entry:TransactionListItem,previousCategory:string|null):Promise<RulePrompt|undefined> {
  const {category_id:categoryId,category_name:categoryName} = entry
  if (!transactionCategoryEditable(entry) || !categoryId || !categoryName || categoryId===previousCategory) return
  const user = c.get('user')
  const dismissed = user.rule_prompt_dismissed_at ? Date.parse(user.rule_prompt_dismissed_at) : 0
  if (user.rule_prompts_disabled || (dismissed && Date.now()-dismissed<86_400_000) || await hasCategoryRule(c.env.DB,categoryId)) return
  return {categoryId,categoryName}
}

function rulePromptRedirect(c:AppContext,id:string,prompt:RulePrompt) {
  const query = new URLSearchParams({notice:`Updated to ${prompt.categoryName}`,
    cta_category_id:prompt.categoryId,cta_category_name:prompt.categoryName})
  return c.redirect(`/transactions/${id}?${query}`,303)
}

function validateEntryType(type:string|undefined) {
  if (type!==undefined && type!=='Transaction') throw new InputError('Invalid transaction type.')
}

function validationSentence(errors:string[]) {
  if(errors.length<2) return errors[0]??''
  if(errors.length===2) return errors.join(' and ')
  return `${errors.slice(0,-1).join(', ')}, and ${errors.at(-1)}`
}

async function newTransactionValidationError(c:AppContext,fields:Record<string,unknown>,error:unknown) {
  const value=(key:string)=>{
    const field=fields[key]
    return Array.isArray(field)?String(field.at(-1)??''):typeof field==='string'?field:''
  }
  const errors:string[]=[]
  const rawDate=value('date')
  let dateConstraintError:string|undefined
  if(!rawDate.trim()) errors.push("Date can't be blank")
  else {
    try { entryDate(rawDate,await familyTimeZone(c.env.DB)) }
    catch(dateError) {
      if(dateError instanceof InputError&&dateError.status===422)
        if(dateError.message==='Enter a valid date in YYYY-MM-DD format.') errors.push("Date can't be blank")
        else dateConstraintError=dateError.message
    }
  }
  if(!value('name').trim()) errors.push("Name can't be blank")
  if(!value('amount').trim()) errors.push("Amount can't be blank")
  if(dateConstraintError) errors.push(dateConstraintError)
  return errors.length?validationSentence(errors):error instanceof Error?error.message:'Unable to save transaction.'
}

function validateEntryableId(id:string|undefined,entry:TransactionListItem) {
  if (id!==undefined && id!==entry.id && id!==entry.transaction_id) throw new InputError('Transaction not found.',404)
}

transactionRoutes.get('/transactions', async (c) => {
  const params = new URL(c.req.url).searchParams
  if (!params.size) {
    const stored = await first<{ transaction_page: string | null }>(c.env.DB,
      `SELECT json_extract(settings,'$.prev_transaction_page_params') AS transaction_page FROM sessions WHERE digest=?`, c.get('sessionDigest'))
    const previous = stored?.transaction_page ? JSON.parse(stored.transaction_page) as TransactionPage : undefined
    if (previous && (Object.keys(previous.q).length || previous.page || previous.per_page)) {
      const restored = transactionPageParams({ ...previous, page:previous.page ?? '1', per_page:previous.per_page ?? '50' })
      return redirect(c, `/transactions?${restored}`)
    }
  }
  const page = transactionPageFromParams(params)
  const calendar = page.calendar ? transactionCalendar(page.calendar, await familyToday(c.env.DB)) : undefined
  if (calendar) page.calendar = { month: calendar.month, day: calendar.day }
  else await storeTransactionPage(c, page)
  const query: Record<string, string> = {}
  if (page.page) query.page = String(Number.parseInt(page.page, 10))
  if (!calendar && page.per_page) query.per_page = String(Number.parseInt(page.per_page, 10))
  const arrays: Record<string, string[]> = {}
  for (const [key, value] of Object.entries(page.q)) {
    if (Array.isArray(value)) arrays[key] = value
    else query[key] = value
  }
  const [results, options, merchants] = await Promise.all([
    queryEntries(c.env.DB, query, arrays, false, { web:true, railsTagSummary:!calendar, defaultPerPage:20, lastPageOnOverflow:true, calendar }),
    choices(c.env.DB,{allPublishedAccounts:true}), assignedMerchants(c.env.DB),
  ])
  const locale = c.get('user').family_locale
  const rightPanel = calendar && <TransactionCalendarDayPanel day={calendar.day} state={page} results={results} locale={locale} />
  return render(c, 'Transactions', <TransactionsIndex results={results} choices={{ ...options, merchants }} state={page} calendar={calendar} locale={locale} />, 200, { rightPanel })
})
async function newTransaction(c:AppContext,account:string|undefined,nature:'inflow'|'outflow',input?:TransactionDraft,error?:string) {
  const db = c.env.DB
  const [options,todayDate,timeZone,householdCurrency] = await Promise.all([
    choices(db),familyToday(db),familyTimeZone(db),familyCurrency(db),
  ])
  const selectedAccount = options.accounts.find(({id})=>id===account)
  let code = selectedAccount?.currency??householdCurrency
  if (typeof input?.currency==='string') {
    try { code=currency(input.currency) } catch { /* Keep the account currency on an invalid submission. */ }
  }
  const content = <NewTransaction {...options} account={selectedAccount?.id} nature={nature} input={input} error={error}
    todayDate={todayDate} minimumDate={minimumEntryDate(timeZone)} defaultCurrency={code} />
  if (error && wantsStream(c)) {
    return c.html(<turbo-stream action="replace" target="modal"><template>{content}</template></turbo-stream>,422,streamHeaders)
  }
  return render(c,'New transaction',content,error?422:200,{frame:'modal'})
}

transactionRoutes.get('/transactions/new',(c)=>
  newTransaction(c,c.req.query('account_id'),c.req.query('nature')==='inflow'?'inflow':'outflow'))

transactionRoutes.post('/transactions',async(c)=>{
  const {nested,fields,type} = transactionEntryParams(await form(c),true)
  try {
    validateEntryType(type)
    const id = await saveTransaction(c.env.DB,{...fields,date:fields.date??''},undefined,{preserveText:nested,queue:c.env.JOBS})
    await autoMatchTransfer(c.env.DB,id)
    const entry = await transactionDetail(c.env.DB,id)
    if (!nested) {
      const prompt = await categoryRulePrompt(c,entry,null)
      return prompt ? rulePromptRedirect(c,id,prompt) : redirect(c,`/transactions/${id}`)
    }
    const fallback = `/accounts/${entry.account_id}`
    const previous = backPath(c,fallback)
    const path = previous.split('?')[0]
    const destination = path==='/transactions'||/^\/accounts\/[^/]+$/.test(path)?previous:fallback
    const message = 'Transaction created'
    if (wantsStream(c)) return c.html(<turbo-stream action="redirect" target={noticePath(destination,message)}><template></template></turbo-stream>,200,streamHeaders)
    return redirect(c,destination,message)
  } catch (error) {
    if (!nested || !(error instanceof InputError) || error.status!==422 || c.req.header('Accept')?.includes('application/json')) throw error
    return newTransaction(c,c.req.query('account_id'),fields.nature==='inflow'?'inflow':'outflow',fields,
      await newTransactionValidationError(c,fields,error))
  }
})

transactionRoutes.post('/transactions/bulk', async (c) => {
  await bulkTransactions(c.env.DB,await form(c),c.env.JOBS)
  return redirect(c, '/transactions', 'Transaction updated')
})
transactionRoutes.on(['DELETE', 'POST'], '/transactions/clear_filter', async (c) => {
  if (c.req.method === 'POST' && (await form(c))._method !== 'delete') return c.notFound()
  const params = new URL(c.req.url).searchParams
  const key = params.get('param_key')
  const value = params.get('param_value')
  const page = transactionPageFromParams(params)
  if (key && Object.hasOwn(page.q, key)) {
    const current = page.q[key]
    const retained = Array.isArray(current) ? current.filter((item) => item !== value) : []
    if (retained.length) page.q[key] = retained
    else delete page.q[key]
  }
  if (!page.q.amount) delete page.q.amount_operator
  if (page.calendar) delete page.page
  else await storeTransactionPage(c, page)
  const target = transactionPageParams(page)
  if (!Object.keys(page.q).length) target.set('filter_cleared', '1')
  return redirect(c, `/transactions?${target}`)
})
transactionRoutes.on(['PATCH','PUT','POST'],'/transactions/:id/category',async(c)=>{
  const db = c.env.DB
  const previous = await transactionDetail(db,c.req.param('id'))
  if (!transactionCategoryEditable(previous)) throw new InputError('Transaction not found.',404)
  const {fields,type,entryableId} = transactionEntryParams(await form(c))
  validateEntryType(type)
  validateEntryableId(entryableId,previous)
  const id = await saveTransaction(db,{category_id:fields.category_id,excluded:fields.excluded},previous.id,
    {allowTransfer:Boolean(previous.transfer_id)})
  const entry = await transactionDetail(db,id)
  const prompt = await categoryRulePrompt(c,entry,previous.category_id)
  const calendar = redirectToTransactionCalendar(c,'Category updated')
  if (calendar) return calendar
  if (wantsStream(c)) return transactionUpdateStream(c,entry,prompt,fields.excluded===undefined)
  if (prompt) return rulePromptRedirect(c,id,prompt)
  return redirect(c,backPath(c,`/transactions/${id}`),'Category updated')
})

async function showAccountChange(c: AppContext, id: string, error?: InputError) {
  const db = c.env.DB
  const entry = await transactionAccountEntry(db, id)
  const linked = entry.kind !== 'transaction' || entry.transfer_id !== null
  const accounts = linked ? [] : await transactionAccountChoices(db, entry)
  const modal = <TransactionAccountModal entry={entry} accounts={accounts}
    error={linked ? 'Remove the transfer before changing its account.' : error?.message} />
  const status = linked || error?.status === 409 ? 409 : error ? 422 : 200
  const stream = 'text/vnd.turbo-stream.html'
  if (error && c.req.header('Turbo-Frame') !== 'modal' && c.req.header('Accept')?.includes(stream)) {
    return c.html(<turbo-stream action="replace" target="modal"><template>{modal}</template></turbo-stream>, status,
      { 'Content-Type': `${stream}; charset=UTF-8`, Vary: 'Accept, Turbo-Frame' })
  }
  return render(c, 'Change account', modal, status, { frame: 'modal' })
}

transactionRoutes.get('/transactions/:id/account/edit', (c) => showAccountChange(c, c.req.param('id')))
transactionRoutes.post('/transactions/:id/account', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const data = await form(c)
  const entry = await transactionAccountEntry(db, id)
  try {
    const account = await changeTransactionAccount(db, entry, data.current_account_id, data.account_id)
    const fallback = `/accounts/${account.id}`
    const previous = backPath(c, fallback)
    const path = previous.split('?')[0]
    const destination = path === '/transactions' || path === `/transactions/${id}` || /^\/accounts\/[^/]+$/.test(path)
      ? previous : fallback
    return redirect(c, destination, `Transaction moved to ${account.name}`)
  } catch (error) {
    if (!(error instanceof InputError) || ![409, 422].includes(error.status) || c.req.header('Accept')?.includes('application/json')) throw error
    return showAccountChange(c, id, error)
  }
})

async function transactionDrawer(c:AppContext,entry:TransactionListItem,draft?:TransactionDraft,error?:string) {
  const db = c.env.DB
  const [options,todayDate] = await Promise.all([choices(db),familyToday(db)])
  const currentMerchant = entry.merchant_id&&!options.merchants.some(({id})=>id===entry.merchant_id)
    ? await first<Merchant>(db,"SELECT * FROM merchants WHERE id=? AND (family_id=(SELECT family_id FROM family_preferences WHERE id=1) OR type='ProviderMerchant')",entry.merchant_id)
    : undefined
  const merchants = currentMerchant?[currentMerchant,...options.merchants]:options.merchants
  const tags = JSON.parse(entry.tags_json) as Tag[]
  return render(c,entry.name,<TransactionShow entry={entry} {...options} merchants={merchants}
    selectedTags={tags.map(({id})=>id)} todayDate={todayDate} locale={c.get('user').family_locale} draft={draft} error={error} />,
  error?422:200,{frame:'drawer'})
}

function transactionUpdateStream(c:AppContext,entry:TransactionListItem,prompt?:RulePrompt,categoryOnly=false) {
  const fromAccount = /^\/accounts\/[^/]+$/.test(backPath(c,'/').split('?')[0])
  const row = fromAccount ? <ActivityEntry entry={entry} /> : <TransactionRow entry={entry} />
  return c.html(<>
    {categoryOnly ? <turbo-stream action="replace" target={`category_menu_transaction_${entry.transaction_id??entry.id}`}><template>
      <TransactionCategory entry={entry} />
    </template></turbo-stream> : <>
      <turbo-stream action="replace" target={`header_entry_${entry.id}`}><template>
        <TransactionHeader entry={entry} locale={c.get('user').family_locale} />
      </template></turbo-stream>
      <turbo-stream action="replace" target={`entry_${entry.id}`}><template>{row}</template></turbo-stream>
      <turbo-stream action="update" target={transactionErrorId(entry.id)}><template></template></turbo-stream>
    </>}
    {prompt&&<turbo-stream action="replace" target="cta"><template>
      <CategoryRuleCTA userId={c.get('user').id} prompt={prompt} />
    </template></turbo-stream>}
    {entry.transfer_id&&c.req.header('Turbo-Frame')==='drawer'&&<turbo-stream action="redirect" target={entryUrl(entry)}
      data-turbo-frame="drawer"><template></template></turbo-stream>}
  </>,200,streamHeaders)
}

transactionRoutes.get('/transactions/:id',async(c)=>{
  const entry = await transactionDetail(c.env.DB,c.req.param('id'))
  if (entry.transfer_id || entry.kind!=='transaction') return redirect(c,entryUrl(entry))
  return transactionDrawer(c,entry)
})

async function destroyTransaction(c:AppContext,id:string,legacy=false) {
  const entry = await transactionDetail(c.env.DB,id)
  if (!['transaction','transfer'].includes(entry.kind)) throw new InputError('Transaction not found.',404)
  await deleteEntry(c.env.DB,entry.id,c.env.JOBS)
  if (legacy) return redirectToTransactionCalendar(c) ?? redirect(c,'/transactions')
  const message = 'Transaction deleted'
  const calendar = redirectToTransactionCalendar(c,message)
  if (calendar) return calendar
  const destination = backPath(c,`/accounts/${entry.account_id}`)
  return redirect(c,destination===`/transactions/${entry.id}`?`/accounts/${entry.account_id}`:destination,message)
}

transactionRoutes.on(['PUT','PATCH','POST'],'/transactions/:id',async(c)=>{
  const data = await form(c)
  if (data._method==='delete') return destroyTransaction(c,c.req.param('id'))
  const db = c.env.DB
  const previous = await transactionDetail(db,c.req.param('id'))
  const {nested,fields,type,entryableId} = transactionEntryParams(data)
  try {
    validateEntryType(type)
    validateEntryableId(entryableId,previous)
    const id = await saveTransaction(db,fields,previous.id,{preserveText:nested,queue:c.env.JOBS})
    await autoMatchTransfer(db,id)
    const entry = await transactionDetail(db,id)
    const prompt = await categoryRulePrompt(c,entry,previous.category_id)
    const calendar = redirectToTransactionCalendar(c,'Transaction updated')
    if (calendar) return calendar
    if (wantsStream(c)) return transactionUpdateStream(c,entry,prompt)
    if (prompt) return rulePromptRedirect(c,id,prompt)
    return redirect(c,backPath(c,`/accounts/${previous.account_id}`),'Transaction updated')
  } catch (error) {
    if (!(error instanceof InputError) || error.status!==422 || c.req.header('Accept')?.includes('application/json')) throw error
    if (wantsStream(c)) return c.html(<turbo-stream action="update" target={transactionErrorId(previous.id)}><template>
      <Notice message={error.message} error />
    </template></turbo-stream>,422,streamHeaders)
    return transactionDrawer(c,previous,fields,error.message)
  }
})

transactionRoutes.delete('/transactions/:id',(c)=>destroyTransaction(c,c.req.param('id')))
transactionRoutes.post('/transactions/:id/delete',(c)=>destroyTransaction(c,c.req.param('id'),true))
