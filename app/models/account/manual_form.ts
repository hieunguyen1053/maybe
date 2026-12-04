import { decimal } from '../../../lib/money'
import { familyCurrency, familyTimeZone, InputError, optional, optionalStoredInteger, sql, touchLedger } from '../application_record'
import { accountInput, accountLockStatement, currentBalanceStatements, insertAccount, openingAnchorStatement, type Account } from '../ledger'
import { commitAccountWrites } from '../sync'
import type { JobQueue } from '../../jobs/dispatch'

export type ExistingManualAccount = { account: Account; currentBalance: string }
export type ManualAccountType = Exclude<Account['type'],'property'>

export async function saveManualAccount(db: D1Database, input:Record<string,unknown>, type:ManualAccountType,
  detailParsers:Record<string,(value:string)=>string|null>, existing?:ExistingManualAccount, subtypes?:string[], queue?:JobQueue,
  integerFields:readonly string[] = []) {
  const account = existing?.account
  if (input.accountable_id && input.accountable_id !== account?.accountable_id) throw new InputError('Account details not found.',404)
  const timeZone = await familyTimeZone(db)
  const id = account?.id ?? crypto.randomUUID()
  const details: Record<string,unknown> = JSON.parse(account?.details ?? '{}')
  const detailUpdates: Record<string,string|null> = {}
  const now = new Date().toISOString()
  const detailLocks: Record<string,string> = {}
  for (const [field, parse] of Object.entries(detailParsers)) {
    if (input[field] === undefined) continue
    const label=field.replaceAll('_',' ')
    const raw = integerFields.includes(field)?optionalStoredInteger(input[field],label):optional(input[field],label)
    const value = raw === null ? null : parse(raw)
    const previous = details[field]
    if (value === (previous ?? null) || (typeof previous==='number' && String(previous)===value)) continue
    detailLocks[field] = now
    detailUpdates[field] = value
  }
  const subtype = input.subtype === undefined ? account?.subtype ?? null : optional(input.subtype,'Subtype')
  if (input.subtype !== undefined && subtype && subtypes && !subtypes.includes(subtype)) throw new InputError('Select a valid account subtype.')
  const balance = input.balance === undefined || input.balance === '' ? undefined : decimal(input.balance,'Current balance').toFixed()
  const original = account?.opening_balance ?? String((type==='loan' ? detailUpdates.initial_balance : undefined) ?? balance ?? '0')
  const data = accountInput({type,name:input.name,currency:account?.currency ?? input.currency ?? await familyCurrency(db),
    opening_balance:original},account,timeZone)
  const lockFields = account ? [...(account.name !== data.name ? ['name'] : []), ...(subtype !== account.subtype ? ['subtype'] : [])]
    : ['family_id','name','accountable_type','accountable_id','balance','cash_balance','currency',...(subtype ? ['subtype'] : [])]

  const statements = account ? [] : [insertAccount(db,id,data),openingAnchorStatement(db,id,data)]
  if (input.name !== undefined || input.subtype !== undefined) {
    statements.push(sql(db,'UPDATE accounts SET name=COALESCE(?,name),subtype=CASE WHEN ? THEN ? ELSE subtype END,updated_at=? WHERE id=?',
      input.name===undefined ? null : data.name,Number(input.subtype!==undefined),subtype,now,id))
  }
  if (Object.keys(detailUpdates).length) {
    statements.push(sql(db,'UPDATE accounts SET details=json_patch(details,?),updated_at=?,accountable_updated_at=? WHERE id=?',
      JSON.stringify({...detailUpdates,locked_attributes:detailLocks}),now,now,id))
  }
  if (lockFields.length) statements.push(accountLockStatement(db,id,lockFields,account?.locked_attributes))
  if (existing && balance !== undefined)
    statements.push(...await currentBalanceStatements(db,existing.account,existing.currentBalance,balance,timeZone))
  const accountIds = !existing || balance!==undefined ? [id] : []
  await commitAccountWrites(db,[...statements,touchLedger(db)],accountIds,queue)
  return id
}
