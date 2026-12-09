import { z } from 'zod'
import { scheduleAccountDeletion } from '../../jobs/application_job'
import { familyCurrency, first, InputError, optional } from '../application_record'
import { accountTypes, getAccount, saveAccount, type Account } from '../ledger'
import { creditCardDetailParsers } from '../credit_card'
import { loanDetailParsers, loanSubtypes } from '../loan'
import { defaultMileageUnit, vehicleDetailParsers } from '../vehicle'
import { propertyAddressFields, propertyOverviewDetails } from '../property'
import { currencyCode, day, id, money, name, notes, requestId, type ToolRegistry } from './tools'

const detailFields = z.strictObject({
  ...Object.fromEntries([...Object.keys(creditCardDetailParsers),...Object.keys(loanDetailParsers),
    ...Object.keys(vehicleDetailParsers),...propertyAddressFields,'year_built','area_value','area_unit']
    .map((key)=>[key,z.string().max(240).nullable().optional()])),
})
const accountFields = {name,currency:currencyCode.optional(),opening_date:day.optional(),opening_balance:money.optional(),
  active:z.boolean().optional(),notes:notes.optional(),subtype:name.nullable().optional(),details:detailFields.optional()}

function accountDetails(type:Account['type'],details?:Record<string,unknown>,creating=false) {
  if (type==='property') {
    const allowed = [...propertyAddressFields,'year_built','area_value','area_unit']
    if (Object.keys(details??{}).some((key)=>!allowed.includes(key))) throw new InputError('Invalid property detail.')
    return {...(creating?{area_unit:'sqft'}:{}),...propertyOverviewDetails(details??{}),
      ...Object.fromEntries(propertyAddressFields.filter((key)=>details?.[key]!==undefined).map((key)=>[key,details?.[key]]))}
  }
  const parsers:Record<string,(value:string)=>string> = type==='vehicle'?vehicleDetailParsers:
    type==='credit_card'?creditCardDetailParsers:type==='loan'?loanDetailParsers:{}
  const result:Record<string,unknown> = type==='vehicle'&&creating?{mileage_unit:defaultMileageUnit}:{}
  for (const [key,value] of Object.entries(details??{})) {
    if (!Object.hasOwn(parsers,key)) throw new InputError(`Invalid account detail: ${key}.`)
    const text=optional(value,key)
    result[key]=text===null?null:parsers[key](text)
  }
  return result
}

function checkSubtype(type:Account['type'],subtype?:string|null) {
  if (type==='loan' && subtype && !loanSubtypes.some(({value})=>value===subtype))
    throw new InputError('Select a valid loan subtype.')
}

export function registerAccounts({db,env,familyId,register,createOnce}:ToolRegistry) {
  register('get_account','Get account details and current computed balance.',z.object({account_id:id}),'read',async({account_id})=>{
    const account=await getAccount(db,account_id,familyId)
    const [computed]=await env.COMPUTE.getByName('report').accountsById([account_id],account.status==='pending_deletion')
    const {id,name,type,currency,classification,opening_date,opening_balance,notes,subtype,status,details}=account
    return {id,name,type,currency,classification,opening_date,opening_balance,notes,subtype,status,
      active:status==='active',details:JSON.parse(details??'{}'),balance:computed?.balance??null}
  })
  register('create_account','Create a manual financial account or asset.',z.strictObject({
    ...accountFields,type:z.enum(Object.keys(accountTypes) as [Account['type'],...Account['type'][]]),request_id:requestId,
  }),'create',async(input)=>{
    const {type,details,subtype}=input
    checkSubtype(type,subtype)
    const accountId=await createOnce('create_account',input,async(receipt)=>saveAccount(db,
      {...input,currency:input.currency??await familyCurrency(db),opening_balance:input.opening_balance??
        (type==='loan'?details?.initial_balance:undefined)},undefined,
      {queue:env.JOBS,lockAttributes:true,receipt,details:accountDetails(type,details,true)}))
    return {id:accountId}
  })
  register('update_account','Update account properties or set active to true or false.',
    z.strictObject({account_id:id,...z.object(accountFields).partial().shape}),'change',async({account_id,...changes})=>{
      const account=await getAccount(db,account_id,familyId)
      if (account.status==='pending_deletion') throw new InputError('Account is pending deletion.',409)
      if (changes.active!==undefined && account.status==='draft') throw new InputError('Finish setting up this draft account first.',409)
      checkSubtype(account.type,changes.subtype)
      await saveAccount(db,changes,account_id,{queue:env.JOBS,lockAttributes:true,
        details:changes.details===undefined?undefined:accountDetails(account.type,changes.details)})
      return {id:account_id}
    })
  register('delete_account','Schedule deletion of an account and its associated data.',
    z.strictObject({account_id:id,request_id:requestId}),'change',async(input)=>{
      const operation_id=await createOnce('delete_account',input,(receipt)=>scheduleAccountDeletion(env,input.account_id,receipt))
      return {operation_id}
    })
  register('get_operation_status','Get the state of a rule or account deletion operation.',
    z.object({operation_id:id}),'read',async({operation_id})=>{
      const job=await first(db,`SELECT j.id,j.kind,j.state,j.error FROM jobs j
        WHERE j.id=? AND EXISTS (SELECT 1 FROM mcp_requests r WHERE r.family_id=? AND r.result_id=j.id
          AND r.tool IN ('apply_rule','delete_account'))`,operation_id,familyId)
      if (!job) throw new InputError('Operation not found.',404)
      return {operation:job}
    })
}
