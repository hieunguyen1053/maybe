import { familyCurrency, familyTimeZone, first, InputError, optional, required, sql, storedInteger, today, touchLedger } from './application_record'
import { accountInput, insertAccount, type Account } from './ledger'

export const propertySubtypes = [
  {value:'single_family_home',label:'Single Family Home'}, {value:'multi_family_home',label:'Multi-Family Home'},
  {value:'condominium',label:'Condominium'}, {value:'townhouse',label:'Townhouse'},
  {value:'investment_property',label:'Investment Property'}, {value:'second_home',label:'Second Home'},
]
export const defaultAreaUnit = 'sqft'
export const propertyAreaUnits = [{value:'sqft',label:'Square Feet'},{value:'sqm',label:'Square Meters'}]
export const propertyDetailFields = ['year_built','area_value','area_unit'] as const
export const propertyAddressFields = ['line1','line2','locality','region','postal_code','country'] as const

type PropertyInput = Record<string,unknown>
type PropertyAddress = Partial<Record<typeof propertyAddressFields[number], string | null>>

export function propertyAddress(details: Record<string,unknown>) {
  const {line1='',line2='',locality='',region='',postal_code='',country=''} = Object.fromEntries(
    propertyAddressFields.map((field)=>[field,details[field] ?? '']))
  return `${line1} ${line2}, ${locality}, ${region} ${postal_code} ${country}`
    .split(',').map((piece)=>piece.trim()).filter(Boolean).join(', ')
}

export async function findProperty(db:D1Database,id:string) {
  const property = await first<Account>(db,`SELECT * FROM visible_accounts WHERE id=? AND type='property'
    AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`,id)
  if (!property) throw new InputError('Account not found.',404)
  return property
}

function overviewDetails(input:PropertyInput) {
  const details: Record<string,string|null> = {}
  for (const field of propertyDetailFields) {
    if (input[field] === undefined) continue
    const label = {year_built:'Year built',area_value:'Area',area_unit:'Area unit'}[field]
    const value = optional(input[field],label)
    details[field] = field==='area_unit' || value===null ? value : storedInteger(value,label)
  }
  return details
}

export async function createProperty(db:D1Database,input:PropertyInput) {
  const id = crypto.randomUUID()
  const timeZone = await familyTimeZone(db)
  const data = accountInput({type:'property',name:input.name,currency:await familyCurrency(db),
    opening_balance:'0',opening_date:today(timeZone),active:'0'},undefined,timeZone)
  const details = {area_unit:defaultAreaUnit,...overviewDetails(input),locked_attributes:{}}
  const subtype = optional(input.subtype,'Property type')
  await db.batch([
    insertAccount(db,id,data),
    sql(db,"UPDATE accounts SET status='draft',subtype=?,details=? WHERE id=?",subtype,JSON.stringify(details),id),
    touchLedger(db),
  ])
  return id
}

export async function updateProperty(db:D1Database,account:Account,input:PropertyInput) {
  if (input.accountable_id && input.accountable_id !== account.accountable_id) throw new InputError('Account details not found.',404)
  const name = input.name===undefined ? null : required(input.name,'Name')
  const subtype = optional(input.subtype,'Property type')
  const details = overviewDetails(input)
  const timestamp = new Date().toISOString()
  const [updated] = await db.batch<Account>([
    sql(db,`UPDATE accounts SET name=COALESCE(?,name),subtype=CASE WHEN ? THEN ? ELSE subtype END,
      details=json_patch(details,?),updated_at=?,accountable_updated_at=? WHERE id=? AND deletion_status='active' RETURNING *`,
      name,Number(input.subtype!==undefined),subtype,JSON.stringify(details),timestamp,timestamp,account.id),
    touchLedger(db),
  ])
  const property = updated.results[0]
  if (!property) throw new InputError('Account not found.',404)
  return property
}

export async function updatePropertyAddress(db:D1Database,account:Account,input:PropertyInput) {
  const details: PropertyAddress = {}
  for (const field of propertyAddressFields) {
    if (input[field] === undefined) continue
    const label = field.replaceAll('_',' ')
    const value = optional(input[field],label)
    details[field] = field==='postal_code' && value!==null ? storedInteger(value,'Postal code') : value
  }
  const timestamp = new Date().toISOString()
  const [updated] = await db.batch<Account>([
    sql(db,`UPDATE accounts SET details=json_patch(details,?), updated_at=?, accountable_updated_at=?,
      active=CASE WHEN status='draft' THEN 1 ELSE active END, status=CASE WHEN status='draft' THEN 'active' ELSE status END
      WHERE id=? AND deletion_status='active' RETURNING *`,JSON.stringify({...details,address_set:true}),timestamp,timestamp,account.id),
    touchLedger(db),
  ])
  const property = updated.results[0]
  if (!property) throw new InputError('Account not found.',404)
  return property
}
