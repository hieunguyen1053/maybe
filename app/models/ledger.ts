import { date, entryDate, familyCurrency, familyTimeZone, familyToday, first, InputError, iso8601Seconds, optional, pageParams, pagination, required, rows, sql, today, touchLedger, defaultTimeZone } from './application_record'
import { amountKey, currency, decimal, formatMoney, Money, optionalDecimal } from '../../lib/money'
import { categoryColors, familyMerchantColors } from './category'
import { shiftDate } from './period'

export const accountTypes = {
  depository: 'Depository',
  investment: 'Investment',
  crypto: 'Crypto',
  property: 'Property',
  vehicle: 'Vehicle',
  other_asset: 'Other Asset',
  credit_card: 'Credit Card',
  loan: 'Loan',
  other_liability: 'Other Liability',
} as const
type AccountType = keyof typeof accountTypes
type Input = Record<string, unknown>
export type Account = {
  id: string; accountable_id:string; name: string; type: AccountType; classification: 'asset' | 'liability'; currency: string
  opening_date: string; opening_balance: string; notes: string; active: number
  locked_attributes?:string
  created_at:string; updated_at:string
  status: 'active' | 'draft' | 'disabled' | 'pending_deletion'
  deletion_status: 'active' | 'pending_deletion'
  subtype?: string | null; details?: string; import_id?:string|null; current_anchor_balance?: string | null; current_anchor_date?: string | null
}
export type Category = { id: string; name: string; classification: 'income' | 'expense'; color: string; icon: string; parent_id: string | null }
export type Tag = { id: string; name: string; color: string }
export type Merchant = {
  id: string; name: string; color?: string | null; family_id?: string | null; logo_url?: string | null
  website_url?: string | null; type?: 'FamilyMerchant' | 'ProviderMerchant'
}
export type Entry = {
  id: string; account_id: string; kind: 'transaction' | 'trade' | 'transfer' | 'valuation'
  transaction_kind:'standard'|'funds_movement'|'cc_payment'|'loan_payment'|'one_time';date: string; name: string
  amount: string; currency: string; notes: string | null; category_id: string | null; merchant_id: string | null
  transfer_id: string | null; security_id: string | null; quantity: string | null; price: string | null; excluded: number
  category_locked: number; merchant_locked: number; name_locked:number; created_at: string; updated_at: string; import_id: string | null
  transfer_status?:'pending'|'confirmed'|null;transfer_source?:'manual'|'match'|null
  transaction_id?:string|null;trade_id?:string|null;valuation_id?:string|null;trade_currency?:string|null
  transaction_created_at?:string|null;transaction_updated_at?:string|null
  trade_created_at?:string|null;trade_updated_at?:string|null
  valuation_created_at?:string|null;valuation_updated_at?:string|null
  valuation_type?:'reconciliation'|'opening_anchor'|'current_anchor'|null
}
type Detail = Entry & {
  account_name: string; account_type: AccountType; category_name: string | null; category_classification: string | null
  category_color: string | null; category_icon: string | null; merchant_name: string | null; tags_json: string
  other_id: string | null; other_name: string | null; other_type: string | null; other_currency: string | null; other_amount:string|null
  inflow_entry_id: string | null
  ticker: string | null
}

export function allAccounts(db: D1Database) {
  return rows<Account>(db, "SELECT * FROM visible_accounts WHERE status IN ('active','draft') ORDER BY name COLLATE NOCASE")
}

function defaultOpeningDate(timeZone=defaultTimeZone) {
  const current=today(timeZone)
  const year=String(Number(current.slice(0,4))-2)
  const monthDay=current.slice(4)==='-02-29'?'-02-28':current.slice(4)
  return year+monthDay
}

export function familyAccounts(db: D1Database) {
  return rows<Account>(db, `SELECT * FROM accounts WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1)
    ORDER BY name COLLATE NOCASE`)
}

export function pendingDeletionAccounts(db: D1Database) {
  return rows<Account>(db, `SELECT a.* FROM accounts a LEFT JOIN imports i ON i.id = a.import_id
    WHERE a.deletion_status = 'pending_deletion' AND (a.import_id IS NULL OR i.status='complete' OR (i.status='failed' AND i.failure_kind='revert'))
    ORDER BY a.name COLLATE NOCASE`)
}

export async function getAccount(db: D1Database, id: unknown, familyId?:string) {
  const account = await first<Account>(db,'SELECT * FROM visible_accounts WHERE id=?'+(familyId===undefined?'':' AND family_id=?'),
    required(id,'Account',64),...(familyId===undefined?[]:[familyId]))
  if (!account) throw new InputError('Account not found.', 404)
  return account
}

export function firstAccountValuation(db: D1Database, id: string) {
  return first<Pick<Entry,'amount'|'currency'>>(db,
    "SELECT amount,currency FROM ledger WHERE account_id=? AND kind='valuation' ORDER BY date,id LIMIT 1",id)
}

export function accountInput(body: Input, current?: Account,timeZone=defaultTimeZone) {
  const name = required(body.name ?? current?.name, 'Account name')
  const type = required(body.type ?? current?.type ?? 'depository', 'Account type', 40)
  if (!Object.hasOwn(accountTypes, type)) throw new InputError('Account type is invalid.')
  const classification = ['credit_card', 'loan', 'other_liability'].includes(type) ? 'liability' : 'asset'
  const code = currency(body.currency || current?.currency || 'VND')
  const openingBalance = decimal(body.opening_balance ?? current?.opening_balance ?? '0').toFixed()
  const openingDate = body.opening_date ? entryDate(body.opening_date,timeZone) : current?.opening_date ?? defaultOpeningDate(timeZone)
  const notes = optional(body.notes ?? current?.notes, 'Notes', 4096) ?? ''
  const active = body.active === undefined ? current?.active ?? 1 : Number(body.active === '1' || body.active === true || body.active === 1)
  return { name, type, classification, currency: code, openingBalance, openingDate, notes, active }
}

export function insertAccount(db: D1Database, id: string, data: ReturnType<typeof accountInput>, importId: string | null = null) {
  const now=new Date().toISOString()
  return sql(db, `INSERT INTO accounts(id,accountable_id,name,type,classification,currency,opening_balance,opening_date,notes,active,status,import_id,created_at,updated_at,accountable_created_at,accountable_updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`, id,crypto.randomUUID(),data.name,data.type,data.classification,data.currency,
  data.openingBalance,data.openingDate,data.notes,data.active,data.active?'active':'disabled',importId,now,now,now,now)
}

export function accountLockStatement(db:D1Database,id:string,fields:string[],existing='{}') {
  let locks:Record<string,unknown>={}
  try { const parsed=JSON.parse(existing); if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)) locks=parsed } catch {}
  const timestamp=new Date().toISOString()
  for(const field of fields) locks[field]=timestamp
  return sql(db,'UPDATE accounts SET locked_attributes=?,updated_at=? WHERE id=?',JSON.stringify(locks),timestamp,id)
}

export async function lockAccountAttributes(db:D1Database,id:string,fields:string[]) {
  if(!fields.length) return
  const account=await first<{locked_attributes:string}>(db,'SELECT locked_attributes FROM accounts WHERE id=?',id)
  if(!account) return
  await accountLockStatement(db,id,fields,account.locked_attributes).run()
}

function openingAnchorName(type:string) {
  if(type==='property'||type==='vehicle') return 'Original purchase price'
  if(type==='loan') return 'Original principal'
  if(['investment','crypto','other_asset'].includes(type)) return 'Opening account value'
  return 'Opening balance'
}

export function openingAnchorStatement(db:D1Database,id:string,data:ReturnType<typeof accountInput>,importId:string|null=null) {
  return insertEntry(db,id+':opening',{accountId:id,date:data.openingDate,name:openingAnchorName(data.type),amount:data.openingBalance,
    currency:data.currency,kind:'valuation',importId,valuationType:'opening_anchor'})
}

export async function saveAccount(db: D1Database, input: Input, id?: string, options:{createOpeningAnchor?:boolean;lockAttributes?:boolean}={}) {
  const current = id ? await getAccount(db, id) : undefined
  const data = accountInput(input, current,await familyTimeZone(db))
  id ??= crypto.randomUUID()
  const now=new Date().toISOString()
  if (current && data.currency !== current.currency &&
      await first(db, 'SELECT id FROM entries WHERE account_id = ? LIMIT 1', id))
    throw new InputError('The currency cannot be changed after an account has transactions.')
  const query = current
    ? sql(db, `UPDATE accounts SET name=?,type=?,classification=?,currency=?,opening_balance=?,opening_date=?,notes=?,active=?,status=?,updated_at=? WHERE id=?`,
      data.name, data.type, data.classification, data.currency, data.openingBalance, data.openingDate, data.notes, data.active,
      Object.hasOwn(input,'active') ? data.active ? 'active' : current.status === 'draft' ? 'draft' : 'disabled' : current.status, now,id)
    : insertAccount(db, id, data)
  const statements:[D1PreparedStatement,...D1PreparedStatement[]]=[query]
  if(!current) {
    if(options.createOpeningAnchor!==false) statements.push(openingAnchorStatement(db,id,data))
  } else if(data.openingBalance!==current.opening_balance || data.openingDate!==current.opening_date) {
    const anchor=await first<{id:string}>(db,"SELECT id FROM entries WHERE account_id=? AND kind='valuation' AND valuation_type='opening_anchor' ORDER BY date LIMIT 1",id)
    if(anchor) statements.push(sql(db,`UPDATE entries SET date=?,name=?,amount=?,amount_key=?,currency=?,updated_at=? WHERE id=?`,
      data.openingDate,openingAnchorName(data.type),data.openingBalance,amountKey(data.openingBalance),data.currency,new Date().toISOString(),anchor.id))
    else statements.push(openingAnchorStatement(db,id,data,current.import_id??null))
  }
  if(options.lockAttributes) {
    const lockFields:string[]=current?[
      ...(data.name!==current.name?['name']:[]),
      ...(data.type!==current.type?['accountable_type']:[]),
      ...(data.currency!==current.currency?['currency']:[]),
      ...(data.openingBalance!==current.opening_balance?['balance','cash_balance']:[]),
    ]:['family_id','name','accountable_type','accountable_id','balance','cash_balance','currency']
    if(typeof input.subtype==='string'&&input.subtype) lockFields.push('subtype')
    if(lockFields.length) statements.push(accountLockStatement(db,id,lockFields,current?.locked_attributes??'{}'))
  }
  await db.batch([...statements, touchLedger(db)])
  return id
}

export async function destroyAccount(db: D1Database, id: string) {
  const pending = await first<{ id: string }>(db,
    "SELECT id FROM accounts WHERE id = ? AND deletion_status = 'pending_deletion'", id)
  if (!pending) return
  const importDependent = await first(db, `SELECT i.id FROM imports i
    WHERE i.account_id = ? AND i.status IN ('processing','reverting') LIMIT 1`, id)
  if (importDependent) throw new InputError('This account has an import in progress.', 409)
  await db.batch([
    sql(db, 'DELETE FROM transfers WHERE id IN (SELECT transfer_id FROM entries WHERE account_id = ?)', id),
    sql(db, 'DELETE FROM accounts WHERE id = ?', id),
    touchLedger(db),
  ])
}

export function choices(db: D1Database) {
  return Promise.all([
    allAccounts(db),
    rows<Category>(db, 'SELECT * FROM categories WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY classification, name'),
    rows<Tag>(db, 'SELECT * FROM tags WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY name'),
    rows<Merchant>(db, "SELECT * FROM merchants WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND type='FamilyMerchant' ORDER BY name"),
  ]).then(([accounts, categories, tags, merchants]) => ({ accounts, categories, tags, merchants }))
}

export function assignedMerchants(db: D1Database) {
  return rows<Merchant>(db, `SELECT DISTINCT m.* FROM merchants m
    JOIN entries e ON e.merchant_id=m.id JOIN accounts a ON a.id=e.account_id
    WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
      AND e.kind IN ('transaction','transfer') ORDER BY m.name`)
}

export function identifiers(value: unknown) {
  const items = Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value]
  if (items.length > 25) throw new InputError('Select no more than 25 items.')
  return [...new Set(items.map((id) => required(id, 'ID', 64)))]
}

export async function signedEntryInput(db:D1Database,body:Input,previous?:Entry,{familyId,preserveText=false}:{familyId?:string;preserveText?:boolean}={}) {
  const account = await getAccount(db,body.account_id??previous?.account_id,familyId)
  const rawName = body.name??body.description??previous?.name
  const normalizedName = required(rawName,'Transaction name')
  if (preserveText && typeof rawName==='string' && rawName.length>240) throw new InputError('Transaction name must be between 1 and 240 characters.')
  const name = preserveText && typeof rawName==='string' ? rawName : normalizedName
  const timeZone=await familyTimeZone(db)
  const day = entryDate(body.date ?? previous?.date ?? today(timeZone),timeZone)
  let amount = decimal(body.amount ?? previous?.amount)
  const nature=typeof body.nature==='string'?body.nature.toLowerCase():body.nature
  if (nature === 'income' || nature === 'inflow') amount = amount.abs().negated()
  if (nature === 'expense' || nature === 'outflow') amount = amount.abs()
  const code = currency(body.currency===undefined||body.currency===null ? previous?.currency ?? account.currency : body.currency)
  const rawNotes = body.notes??previous?.notes
  if (preserveText && typeof rawNotes==='string' && rawNotes.length>4096) throw new InputError('Notes are too long.')
  const notes = preserveText && typeof rawNotes==='string' ? rawNotes : optional(rawNotes,'Notes',4096)
  const category = body.category_id === undefined ? previous?.category_id ?? null : optional(body.category_id, 'Category', 64)
  const merchant = body.merchant_id === undefined ? previous?.merchant_id ?? null : optional(body.merchant_id, 'Merchant', 64)
  const tags = body.tag_ids === undefined ? null : identifiers(body.tag_ids)
  const exclude = body.excluded === undefined ? previous?.excluded ?? 0 : Number(body.excluded === '1' || body.excluded === true)
  return { account, name, day, amount: amount.toFixed(), code, notes, category, merchant, tags, exclude }
}

type SecurityReference = { ticker: string; exchange: string }

type EntryData = {
  accountId: string; date: string; name: string; amount: string; currency: string
  notes?: string | null; category?: string | null; merchant?: string | null; kind?: Entry['kind']; transfer?: string
  security?: string | SecurityReference; quantity?: string; price?: string; importId?: string|null; excluded?: number
  valuationType?:Entry['valuation_type'];domainId?:string;nameLocked?:boolean;categoryLocked?:boolean;merchantLocked?:boolean
  transactionKind?:Entry['transaction_kind']
}

export function insertEntry(db: D1Database, id: string, data: EntryData) {
  const kind=data.kind ?? 'transaction'
  const domainId=data.domainId ?? crypto.randomUUID()
  const security = data.security
  const lookup = typeof security === 'object' ? security : undefined
  return sql(db, `INSERT INTO entries(id,account_id,kind,transaction_kind,date,name,amount,amount_key,currency,notes,category_id,merchant_id,
      transfer_id,security_id,quantity,price,import_id,excluded,category_locked,merchant_locked,name_locked,valuation_type,transaction_id,trade_id,valuation_id,trade_currency)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,${lookup ? '(SELECT id FROM securities WHERE ticker=? AND exchange=?)' : '?'},?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO NOTHING`,
  id,data.accountId,kind,data.transactionKind??'standard',data.date,data.name,data.amount,amountKey(data.amount),data.currency,
  data.notes ?? null, data.category ?? null, data.merchant ?? null, data.transfer ?? null,
  ...(lookup ? [lookup.ticker, lookup.exchange] : [typeof security === 'string' ? security : null]),
  data.quantity ?? null, data.price ?? null, data.importId ?? null, data.excluded ?? 0,
  Number(data.categoryLocked ?? Boolean(data.category)),Number(data.merchantLocked ?? Boolean(data.merchant)),Number(Boolean(data.nameLocked)),
  data.valuationType ?? null,['transaction','transfer'].includes(kind)?domainId:null,kind==='trade'?domainId:null,kind==='valuation'?domainId:null,
  kind==='trade'?data.currency:null)
}

function tagStatements(db: D1Database, id: string, tags: string[] | null, previousTags:string[] = []) {
  if (!tags) return []
  const before=[...previousTags].sort(),after=[...tags].sort()
  if(before.length===after.length&&before.every((tag,index)=>tag===after[index])) return []
  return [
    sql(db, 'DELETE FROM entry_tags WHERE entry_id = ?', id),
    ...tags.map((tag) => sql(db, 'INSERT INTO entry_tags(entry_id,tag_id) VALUES (?,?)', id, tag)),
    ...(tags.length?[sql(db, 'UPDATE entries SET tag_locked=1 WHERE id=?', id)]:[]),
  ]
}

export async function getEntry(db: D1Database, id: string) {
  const entry = await first<Entry>(db, 'SELECT * FROM ledger WHERE id = ?', id)
  if (!entry) throw new InputError('Transaction not found', 404)
  return entry
}

const householdTransaction = `FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
  WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)`
const eligibleTransactionAccounts = `FROM visible_accounts WHERE status='active' AND currency=? AND id<>?
  AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`

type TransactionAccountEntry = Pick<Entry, 'id' | 'account_id' | 'currency' | 'kind' | 'transfer_id'> & { account_name: string }

export async function transactionAccountEntry(db: D1Database, id: string) {
  const entry = await first<TransactionAccountEntry>(db, `SELECT e.id,e.account_id,e.currency,e.kind,e.transfer_id,a.name AS account_name
    ${householdTransaction} AND e.id=? AND e.kind IN ('transaction','transfer')`, id)
  if (!entry) throw new InputError('Transaction not found.', 404)
  return entry
}

export function transactionAccountChoices(db: D1Database, entry: TransactionAccountEntry) {
  return rows<Account>(db, `SELECT * ${eligibleTransactionAccounts} ORDER BY name COLLATE NOCASE`, entry.currency, entry.account_id)
}

export async function changeTransactionAccount(db: D1Database, entry: TransactionAccountEntry, currentId: unknown, destinationId: unknown) {
  if (entry.kind !== 'transaction' || entry.transfer_id)
    throw new InputError('Remove the transfer before changing its account.', 409)
  const conflict = 'This transaction or account changed. Choose an account and try again.'
  if (required(currentId, 'Current account', 64) !== entry.account_id) throw new InputError(conflict, 409)
  const destination = await first<Pick<Account, 'id' | 'name'>>(db, `SELECT id,name ${eligibleTransactionAccounts} AND id=?`,
    entry.currency, entry.account_id, required(destinationId, 'Account', 64))
  if (!destination) throw new InputError(`Choose another active ${entry.currency} account.`)

  const [updated] = await db.batch([
    sql(db, `UPDATE entries SET account_id=?,updated_at=?
      WHERE id=? AND account_id=? AND currency=? AND kind='transaction' AND transfer_id IS NULL
        AND EXISTS(SELECT 1 ${householdTransaction} AND e.id=entries.id)
        AND EXISTS(SELECT 1 ${eligibleTransactionAccounts} AND id=?)`,
    destination.id, new Date().toISOString(), entry.id, entry.account_id, entry.currency,
    entry.currency, entry.account_id, destination.id),
    touchLedger(db),
  ])
  if (updated.meta.changes !== 1) throw new InputError(conflict, 409)
  return destination
}

export async function saveTransaction(db:D1Database,body:Input,id?:string,
  {allowTransfer=false,familyId,preserveText=false}:{allowTransfer?:boolean;familyId?:string;preserveText?:boolean}={}) {
  const previous = id ? await getEntry(db, id) : undefined
  if (previous && previous.kind !== 'transaction' && !(allowTransfer && previous.kind === 'transfer'))
    throw new InputError('Edit this entry from its transfer or investment page.', 409)
  if (previous && body.account_id != null && body.account_id !== previous.account_id)
    throw new InputError('Use Change account to move this transaction.')
  const data = await signedEntryInput(db,body,previous,{familyId,preserveText})
  const rawKind=body.transaction_kind??body['entry[entryable_attributes][kind]']??previous?.transaction_kind??'standard'
  if(!['standard','funds_movement','cc_payment','loan_payment','one_time'].includes(String(rawKind)))
    throw new InputError('Select a valid transaction type.')
  const transactionKind=String(rawKind) as Entry['transaction_kind']
  id ??= crypto.randomUUID()
  const familyScope = familyId===undefined?'':' AND family_id=?'
  const familyArgs = familyId===undefined?[]:[familyId]
  if (data.category && !await first(db,'SELECT id FROM categories WHERE id=?'+familyScope,data.category,...familyArgs))
    throw new InputError('Category not found.')
  if (data.merchant && !await first(db,"SELECT id FROM merchants WHERE id=?"+(familyId===undefined?'':" AND (family_id=? OR type='ProviderMerchant')"),data.merchant,...familyArgs))
    throw new InputError('Merchant not found.')
  if (data.tags?.length) {
    const valid = await first<{count:number}>(db,'SELECT COUNT(*) AS count FROM tags WHERE id IN (SELECT value FROM json_each(?))'+familyScope,JSON.stringify(data.tags),...familyArgs)
    if (valid?.count !== data.tags.length) throw new InputError('One or more tags were not found.')
  }
  const previousTags=previous&&data.tags ? await rows<{tag_id:string}>(db,'SELECT tag_id FROM entry_tags WHERE entry_id=?',previous.id) : []
  const categoryLocked=previous ? body.category_id===undefined ? previous.category_locked : data.category===previous.category_id ? previous.category_locked : 1 : 0
  const merchantLocked=previous ? body.merchant_id===undefined ? previous.merchant_locked : data.merchant===previous.merchant_id ? previous.merchant_locked : 1 : 0
  const nameLocked=previous ? body.name===undefined ? previous.name_locked : data.name===previous.name ? previous.name_locked : 1 : 0

  const write = previous
    ? sql(db, `UPDATE entries SET date=?,name=?,amount=?,amount_key=?,currency=?,notes=?,category_id=?,merchant_id=?,transaction_kind=?,
      excluded=?,category_locked=?,merchant_locked=?,name_locked=?,updated_at=? WHERE id=?`, data.day, data.name, data.amount,
    amountKey(data.amount), data.code, data.notes, data.category, data.merchant,transactionKind,data.exclude,
    categoryLocked,merchantLocked,nameLocked,
    new Date().toISOString(), id)
    : insertEntry(db, id, { accountId: data.account.id, date: data.day, name: data.name, amount: data.amount,
      currency: data.code, notes: data.notes, category: data.category, merchant: data.merchant, excluded: data.exclude,nameLocked:true,transactionKind })
  await db.batch([write, ...tagStatements(db, id, data.tags,previousTags.map(({tag_id})=>tag_id)), touchLedger(db)])
  return id
}

async function destroyEntries(db:D1Database,ids:string[]) {
  const selected=JSON.stringify(ids)
  const transferIds=(await rows<{transfer_id:string}>(db,`SELECT DISTINCT transfer_id FROM entries
    WHERE id IN (SELECT value FROM json_each(?)) AND transfer_id IS NOT NULL`,selected)).map(({transfer_id})=>transfer_id)
  const openingAccountIds=[...new Set((await rows<{account_id:string}>(db,`SELECT DISTINCT account_id FROM entries
    WHERE id IN (SELECT value FROM json_each(?)) AND kind='valuation' AND valuation_type='opening_anchor'`,selected)).map(({account_id})=>account_id))]
  const todayDate=openingAccountIds.length?await familyToday(db):''
  const transferList=JSON.stringify(transferIds)
  const statements:D1PreparedStatement[]=[]
  if(transferIds.length) statements.push(
    sql(db,`UPDATE entries SET kind='transaction',transaction_kind='standard',transfer_id=NULL
      WHERE transfer_id IN (SELECT value FROM json_each(?))`,transferList),
    sql(db,'DELETE FROM transfers WHERE id IN (SELECT value FROM json_each(?))',transferList),
  )
  const deletionIndex=statements.length
  statements.push(sql(db,'DELETE FROM entries WHERE id IN (SELECT value FROM json_each(?)) RETURNING id',selected))
  for(const accountId of openingAccountIds) {
    const remainingAnchor=await first<{date:string;amount:string}>(db,`SELECT date,amount FROM entries
      WHERE account_id=? AND kind='valuation' AND valuation_type='opening_anchor'
        AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY date,id LIMIT 1`,accountId,selected)
    let openingBalance='0',openingDate:string
    if(remainingAnchor) {
      openingBalance=remainingAnchor.amount
      openingDate=remainingAnchor.date
    } else {
      const [valuation,entry]=await Promise.all([
        first<{date:string}>(db,`SELECT date FROM entries WHERE account_id=? AND kind='valuation'
          AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY date,id LIMIT 1`,accountId,selected),
        first<{date:string}>(db,`SELECT date FROM entries WHERE account_id=? AND kind!='valuation'
          AND id NOT IN (SELECT value FROM json_each(?)) ORDER BY date,id LIMIT 1`,accountId,selected),
      ])
      const candidates=[valuation?.date,entry?shiftDate(entry.date,-1):undefined].filter((value):value is string=>Boolean(value)).sort()
      openingDate=candidates[0]??todayDate
    }
    statements.push(sql(db,'UPDATE accounts SET opening_balance=?,opening_date=?,updated_at=? WHERE id=?',
      openingBalance,openingDate,new Date().toISOString(),accountId))
  }
  const result = await db.batch([...statements,touchLedger(db)])
  return result[deletionIndex].results.length
}

export async function deleteEntry(db: D1Database, id: string) {
  const entry = await getEntry(db, id)
  await destroyEntries(db,[entry.id])
}

export async function saveTransfer(db: D1Database, data: Input, existing?: string) {
  const [from, to,timeZone] = await Promise.all([getAccount(db, data.from_account_id), getAccount(db, data.to_account_id),familyTimeZone(db)])
  if (from.id === to.id) throw new InputError('Must be from different accounts')
  const amount = decimal(data.amount, 'Amount', 48).abs()
  const outflow = amount.toDecimalPlaces(4)
  const day = entryDate(data.date ?? today(timeZone),timeZone)
  let exchangeRate = new Money(1)
  if (from.currency !== to.currency) {
    const direct = await first<{rate:string}>(db,'SELECT rate FROM market_rates WHERE from_currency=? AND to_currency=? AND date=?',from.currency,to.currency,day)
    if (direct) exchangeRate = new Money(direct.rate)
  }
  const inflow = decimal(amount.times(exchangeRate).toFixed(), 'Converted amount')
  if (from.currency !== to.currency && (!outflow.gt(0) || !inflow.gt(0))) throw new InputError('Must have opposite amounts')
  const paymentType = to.type === 'loan' ? 'loan_payment' : to.classification === 'liability' ? 'cc_payment' : 'funds_movement'
  const prefix = to.classification === 'liability' ? 'Payment' : 'Transfer'
  const outflowName = prefix + ' to ' + to.name
  const inflowName = prefix + ' from ' + from.name
  const id = existing ?? crypto.randomUUID()
  if (existing && !await first(db, 'SELECT id FROM transfers WHERE id = ?', existing))
    throw new InputError('Transfer not found.', 404)
  await db.batch([
    sql(db, `INSERT INTO transfers(id,name,date,status,source,payment_type,inflow_entry_id,outflow_entry_id)
      VALUES (?,?,?,'confirmed','manual',?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,date=excluded.date,
      status='confirmed',source='manual',payment_type=excluded.payment_type,inflow_entry_id=excluded.inflow_entry_id,outflow_entry_id=excluded.outflow_entry_id`,
    id, outflowName, day, paymentType, id + ':in', id + ':out'),
    sql(db, 'DELETE FROM entries WHERE transfer_id = ?', id),
    insertEntry(db, id + ':out', { accountId: from.id, date: day, name: outflowName, amount: outflow.toFixed(), currency: from.currency, transfer: id, kind: 'transfer',transactionKind:paymentType }),
    insertEntry(db, id + ':in', { accountId: to.id, date: day, name: inflowName, amount: inflow.negated().toFixed(), currency: to.currency, transfer: id, kind: 'transfer',transactionKind:'funds_movement' }),
    touchLedger(db),
  ])
  return id
}

const detailSql = `SELECT e.*, a.name AS account_name, a.type AS account_type,
  c.name AS category_name, c.classification AS category_classification, c.color AS category_color, c.icon AS category_icon,
  m.name AS merchant_name, s.ticker, t.status AS transfer_status, t.source AS transfer_source, t.inflow_entry_id,
  oa.id AS other_id, oa.name AS other_name, oa.type AS other_type, o.currency AS other_currency, o.amount AS other_amount,
  (SELECT json_group_array(json_object('id',t.id,'name',t.name,'color',t.color))
    FROM entry_tags et JOIN tags t ON t.id = et.tag_id WHERE et.entry_id = e.id) AS tags_json
  FROM ledger e JOIN visible_accounts a ON a.id = e.account_id
  LEFT JOIN categories c ON c.id = e.category_id LEFT JOIN merchants m ON m.id = e.merchant_id
  LEFT JOIN securities s ON s.id = e.security_id
  LEFT JOIN transfers t ON t.id=e.transfer_id
  LEFT JOIN entries o ON o.transfer_id=e.transfer_id AND o.id!=e.id
    AND EXISTS(SELECT 1 FROM accounts other WHERE other.id=o.account_id AND other.family_id=a.family_id)
  LEFT JOIN accounts oa ON oa.id = o.account_id`

export async function transactionDetail(db:D1Database,id:string,familyId?:string) {
  const scope = familyId===undefined?'':' AND a.family_id=?'
  const result = await first<Detail>(db,detailSql+' WHERE (e.id=? OR e.transaction_id=?)'+scope+' ORDER BY CASE WHEN e.id=? THEN 0 ELSE 1 END LIMIT 1',
    id,id,...(familyId===undefined?[]:[familyId]),id)
  if (!result) throw new InputError('Transaction not found', 404)
  return result
}

export function transferEntries(db: D1Database, id: string) {
  return rows<Detail>(db, detailSql + ' WHERE e.transfer_id = ?', id)
}

export async function transactionEntryId(db:D1Database,id:string,familyId?:string) {
  const entry=await first<{id:string}>(db,`SELECT e.id FROM ledger e JOIN accounts a ON a.id=e.account_id
    WHERE e.kind IN ('transaction','transfer') AND (e.id=? OR e.transaction_id=?)${familyId===undefined?'':' AND a.family_id=?'}
    ORDER BY CASE WHEN e.id=? THEN 0 ELSE 1 END LIMIT 1`,id,id,...(familyId===undefined?[]:[familyId]),id)
  if(!entry) throw new InputError('Transaction not found',404)
  return entry.id
}

type Query = Record<string, string>
type SearchCandidate = Pick<Detail,'id'|'date'|'created_at'|'name'|'notes'|'amount'|'transaction_kind'|'currency'|'kind'> & {
  merchant_name:string|null;rate:string|null
}

function ilikeRegex(pattern:string) {
  let source='^'
  const characters=[...pattern]
  for(let index=0;index<characters.length;index++) {
    const character=characters[index]
    if(character==='\\'&&index+1<characters.length) {
      source+=characters[++index].replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
    } else if(character==='%') source+='[\\s\\S]*'
    else if(character==='_') source+='[\\s\\S]'
    else source+=character.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  }
  return new RegExp(source+'$','iu')
}

type EntryQueryOptions = {
  web?: boolean; order?: 'asc' | 'desc'; includeDisabled?: boolean; defaultPerPage?: number; lastPageOnOverflow?: boolean
  familyId?:string
  calendar?: { start: string; end: string; day: string }
}

export async function queryEntries(db: D1Database, query: Query, arrays: Record<string, string[]> = {}, includeAll = false,
  options: EntryQueryOptions = {}) {
  const result = await queryEntriesPage(db, query, arrays, includeAll, options)
  if (!options.lastPageOnOverflow || result.pagination.page <= result.pagination.total_pages) return result
  return queryEntriesPage(db, { ...query, page:String(result.pagination.total_pages) }, arrays, includeAll, options)
}

async function queryEntriesPage(db: D1Database, query: Query, arrays: Record<string, string[]>, includeAll: boolean,
  options: EntryQueryOptions) {
  const { page, perPage } = pageParams(query,options.defaultPerPage??25)
  const { calendar } = options
  const summarize = options.web && !includeAll
  const summaryCurrency = summarize ? await familyCurrency(db) : 'VND'
  const rateJoin = 'LEFT JOIN market_rates r ON r.date=e.date AND r.from_currency=e.currency AND r.to_currency=?'
  const emptySummary = () => ({ income: new Money(0), expenses: new Money(0) })
  const summary = emptySummary()
  const dailySummaries = calendar ? new Map<string, ReturnType<typeof emptySummary>>() : undefined
  function addToSummary(row: Pick<SearchCandidate, 'date' | 'amount' | 'transaction_kind' | 'rate'>) {
    if (row.transaction_kind === 'funds_movement' || row.transaction_kind === 'cc_payment') return
    const amount = new Money(row.amount)
    const converted = amount.times(row.rate ?? 1).abs()
    const key = amount.isNegative() ? 'income' : 'expenses'
    summary[key] = summary[key].plus(converted)
    if (dailySummaries) {
      const day = dailySummaries.get(row.date) ?? emptySummary()
      day[key] = day[key].plus(converted)
      dailySummaries.set(row.date, day)
    }
  }
  const totals = ({ income, expenses }: ReturnType<typeof emptySummary>) =>
    ({ currency: summaryCurrency, income: income.toFixed(0), expenses: expenses.toFixed(0) })
  function result(entries: Detail[], matchCount: number) {
    return { entries, pagination: pagination(page, perPage, matchCount), totals: totals(summary),
      dailyTotals: dailySummaries && new Map([...dailySummaries].map(([day, sum]) => [day, totals(sum)])) }
  }
  const where: string[] = []
  const args: string[] = []
  function condition(clause: string, item: string | undefined) {
    if (item !== undefined && item !== '') { where.push(clause); args.push(item) }
  }
  function inList(column: string, name: string) {
    const data = arrays[name] ?? (query[name] === undefined ? [] : [query[name]])
    if (data.length) condition(column + ' IN (SELECT value FROM json_each(?))', JSON.stringify(identifiers(data)))
  }

  if (!includeAll) where.push("e.kind IN ('transaction', 'transfer')")
  condition('a.family_id=?',options.familyId)
  condition('e.account_id = ?', query.account_id)
  if (query.category_id === 'uncategorized' && options.web) where.push('e.category_id IS NULL')
  else condition('e.category_id = ?', query.category_id)
  condition('e.merchant_id = ?', query.merchant_id)
  condition('e.date >= ?', query.start_date ? date(query.start_date) : '')
  condition('e.date <= ?', query.end_date ? date(query.end_date) : '')
  condition('e.date >= ?', calendar?.start)
  condition('e.date <= ?', calendar?.end)
  condition('e.amount_key >= ?', query.min_amount ? amountKey(decimal(query.min_amount).toFixed()) : '')
  condition('e.amount_key <= ?', query.max_amount ? amountKey(decimal(query.max_amount).toFixed()) : '')
  inList('e.account_id', 'account_ids')
  inList('e.category_id', 'category_ids')
  inList('e.merchant_id', 'merchant_ids')
  const tags = arrays.tag_ids ?? (query.tag_ids === undefined ? [] : [query.tag_ids])
  if (tags.length) condition('EXISTS(SELECT 1 FROM entry_tags t WHERE t.entry_id = e.id AND t.tag_id IN (SELECT value FROM json_each(?)))', JSON.stringify(identifiers(tags)))
  if (query.type?.toLowerCase() === 'income') where.push("e.amount_key < '10000000000000000000'")
  if (query.type?.toLowerCase() === 'expense') where.push("e.amount_key > '10000000000000000000'")
  const includeDisabled = options.includeDisabled || (options.web && /^(false|f|off|0)$/i.test(query.active_accounts_only ?? ''))
  if(!includeDisabled) where.push("a.status IN ('active','draft')")
  if (options.web) {
    inList('a.name', 'accounts')
    inList('m.name', 'merchants')
    if (arrays.tags?.length) condition(`EXISTS(SELECT 1 FROM entry_tags et JOIN tags t ON t.id=et.tag_id
      WHERE et.entry_id=e.id AND t.name IN (SELECT value FROM json_each(?)))`, JSON.stringify(arrays.tags.slice(0,25)))
    if (arrays.categories?.length) {
      const names = arrays.categories.slice(0, 25)
      condition(`(c.name IN (SELECT value FROM json_each(?))${names.includes('Uncategorized') ? " OR (e.category_id IS NULL AND e.transaction_kind NOT IN ('funds_movement','cc_payment'))" : ''})`, JSON.stringify(names))
    }
    const zero = '10000000000000000000'
    if (arrays.types?.length) {
      const transfers = "e.transaction_kind IN ('funds_movement','cc_payment','loan_payment')"
      const expenses = `e.amount_key >= '${zero}'`
      const income = `e.amount_key <= '${zero}'`
      switch ([...arrays.types].sort().join(',')) {
        case 'transfer': where.push(transfers); break
        case 'expense': where.push(`(${expenses} AND NOT (${transfers}))`); break
        case 'income': where.push(`(${income} AND NOT (${transfers}))`); break
        case 'expense,transfer': where.push(`(${expenses} OR ${transfers})`); break
        case 'income,transfer': where.push(`(${income} OR ${transfers})`); break
        case 'expense,income': where.push(`NOT (${transfers})`); break
      }
    }
    if (query.amount && ['equal','greater','less'].includes(query.amount_operator)) {
      const value = decimal(query.amount).abs()
      if (query.amount_operator === 'equal') {
        const margin = new Money('0.01')
        const min = Money.max(value.minus(margin), 0).toFixed()
        const max = Money.min(value.plus(margin), '999999999999999.9999').toFixed()
        where.push('((e.amount_key BETWEEN ? AND ?) OR (e.amount_key BETWEEN ? AND ?))')
        args.push(amountKey(min), amountKey(max), amountKey(new Money(max).neg().toFixed()), amountKey(new Money(min).neg().toFixed()))
      } else if (query.amount_operator === 'greater') {
        where.push('(e.amount_key > ? OR e.amount_key < ?)')
        args.push(amountKey(value.toFixed()), amountKey(value.neg().toFixed()))
      } else {
        where.push('(e.amount_key < ? AND e.amount_key > ?)')
        args.push(amountKey(value.toFixed()), amountKey(value.neg().toFixed()))
      }
    }
  }
  const search = query.search?.trim() ? '%' + (options.web ? query.search.replace(/[\\%_]/g, '\\$&') : query.search) + '%' : undefined
  const unicodeSearch = search !== undefined && /[^\x00-\x7f]/.test(search)
  if (search && !unicodeSearch) {
    if (options.web) {
      where.push('e.name LIKE ? ESCAPE char(92)')
      args.push(search)
    } else {
      where.push('(e.name LIKE ? ESCAPE char(92) OR e.notes LIKE ? ESCAPE char(92) OR m.name LIKE ? ESCAPE char(92))')
      args.push(search, search, search)
    }
  }
  const filter = where.length ? ' WHERE ' + where.join(' AND ') : ''
  const order = options.order === 'asc' ? 'ASC' : 'DESC'
  if(unicodeSearch) {
    const matcher=ilikeRegex(search!)
    const pageStart=(page-1)*perPage,pageEnd=pageStart+perPage,pageSize=250
    const candidateFilter=filter||' WHERE 1=1'
    let cursor:SearchCandidate|undefined
    let matchCount=0
    const selectedIds:string[]=[]
    for(;;) {
      const compare=order==='ASC'?'>':'<'
      const cursorWhere=cursor?` AND (e.date,CASE WHEN e.kind='valuation' THEN 1 ELSE 0 END,e.created_at,e.id) ${compare} (?,?,?,?)`:''
      const cursorArgs=cursor?[cursor.date,Number(cursor.kind==='valuation'),cursor.created_at,cursor.id]:[]
      const candidates=await rows<SearchCandidate>(db,`SELECT e.id,e.date,e.created_at,e.name,e.notes,e.amount,e.transaction_kind,e.currency,e.kind,
          m.name AS merchant_name,${summarize ? 'r.rate' : 'NULL AS rate'}
        FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
        LEFT JOIN merchants m ON m.id=e.merchant_id LEFT JOIN categories c ON c.id=e.category_id
        ${summarize ? rateJoin : ''}
        ${candidateFilter}${cursorWhere} ORDER BY e.date ${order},CASE WHEN e.kind='valuation' THEN 1 ELSE 0 END ${order},
          e.created_at ${order},e.id ${order} LIMIT ?`,
        ...(summarize ? [summaryCurrency] : []),...args,...cursorArgs,pageSize)
      if(!candidates.length) break
      for(const candidate of candidates) {
        const matches = matcher.test(candidate.name) || (!options.web && (matcher.test(candidate.notes ?? '') || matcher.test(candidate.merchant_name ?? '')))
        if(!matches) continue
        if (summarize) addToSummary(candidate)
        if (calendar && candidate.date !== calendar.day) continue
        if(matchCount>=pageStart&&matchCount<pageEnd) selectedIds.push(candidate.id)
        matchCount++
      }
      cursor=candidates[candidates.length-1]
      if(candidates.length<pageSize) break
    }
    let entries:Detail[]=[]
    if(selectedIds.length) {
      const detailRows=await rows<Detail>(db,detailSql+' WHERE e.id IN (SELECT value FROM json_each(?))',JSON.stringify(selectedIds))
      const details=new Map(detailRows.map((entry)=>[entry.id,entry]))
      entries=selectedIds.flatMap((id)=>{const entry=details.get(id);return entry?[entry]:[]})
    }
    return result(entries, matchCount)
  }
  const selectedFilter = calendar ? `${filter} AND e.date = ?` : filter
  const selectedArgs = calendar ? [...args, calendar.day] : args
  const results = await db.batch([
    sql(db, detailSql + selectedFilter + ` ORDER BY e.date ${order},CASE WHEN e.kind='valuation' THEN 1 ELSE 0 END ${order},
      e.created_at ${order},e.id ${order} LIMIT ? OFFSET ?`, ...selectedArgs, perPage, (page - 1) * perPage),
    sql(db, `SELECT COUNT(*) AS count FROM ledger e JOIN visible_accounts a ON a.id = e.account_id
      LEFT JOIN merchants m ON m.id = e.merchant_id LEFT JOIN categories c ON c.id=e.category_id` + selectedFilter, ...selectedArgs),
    ...(summarize ? [sql(db, `SELECT e.date,e.amount,e.transaction_kind,r.rate
      FROM ledger e JOIN visible_accounts a ON a.id=e.account_id LEFT JOIN merchants m ON m.id=e.merchant_id
      LEFT JOIN categories c ON c.id=e.category_id
      ${rateJoin}
      ` + filter, summaryCurrency, ...args)] : []),
  ])
  for (const row of (results[2]?.results ?? []) as Pick<SearchCandidate, 'date' | 'amount' | 'transaction_kind' | 'rate'>[]) addToSummary(row)
  return result(results[0].results as Detail[], Number((results[1].results[0] as { count?: number } | undefined)?.count ?? 0))
}

export function serializeTransaction(e: Detail) {
  const tags = JSON.parse(e.tags_json) as Tag[]
  const isInflow = e.inflow_entry_id ? e.inflow_entry_id === e.id : e.amount.startsWith('-')
  const transferAmount = new Money(isInflow ? e.amount : e.other_amount ?? e.amount).abs()
  const transferCurrency = isInflow ? e.currency : e.other_currency ?? e.currency
  return {
    id: e.transaction_id ?? e.id, date: e.date, amount: formatMoney(e.amount, e.currency), currency: e.currency, name: e.name,
    notes: e.notes, classification: new Money(e.amount).isNegative() ? 'income' : 'expense',
    account: { id: e.account_id, name: e.account_name, account_type: e.account_type },
    category: e.category_id ? { id: e.category_id, name: e.category_name, classification: e.category_classification, color: e.category_color, icon: e.category_icon } : null,
    merchant: e.merchant_id ? { id: e.merchant_id, name: e.merchant_name } : null,
    tags,
    transfer: e.transfer_id ? {
      id: e.transfer_id, amount: formatMoney(transferAmount, transferCurrency), currency: transferCurrency,
      ...(e.other_id ? { other_account: { id: e.other_id, name: e.other_name, account_type: e.other_type } } : {}),
    } : null,
    created_at: iso8601Seconds(e.transaction_created_at ?? e.created_at),
    updated_at: iso8601Seconds(e.transaction_updated_at ?? e.updated_at),
  }
}

export async function bulkTransactions(db: D1Database, data: Input) {
  const rawIds = Array.isArray(data.ids) ? data.ids : data.ids == null || data.ids === '' ? [] : [data.ids]
  const ids = [...new Set(rawIds.filter((id) => id !== '').map((id) => required(id, 'ID', 64)))]
  if (!ids.length) return 0
  const familyId = '(SELECT family_id FROM family_preferences WHERE id=1)'
  const ownedEntries = `FROM ledger e JOIN accounts a ON a.id=e.account_id
    WHERE a.family_id=${familyId} AND e.id IN (SELECT value FROM json_each(?))`
  const selection = await rows<Pick<Entry, 'id' | 'account_id' | 'kind' | 'valuation_type'>>(db,
    `SELECT e.id,e.account_id,e.kind,e.valuation_type ${ownedEntries}`, JSON.stringify(ids))
  const selectedIds = selection.map(({ id }) => id)
  if (!selectedIds.length) return 0
  if (data.action === 'delete') return destroyEntries(db, selectedIds)

  const list = JSON.stringify(selectedIds)
  const selected = `SELECT e.id ${ownedEntries}`
  const date = typeof data.date === 'string' && data.date.trim() ? entryDate(data.date, await familyTimeZone(db)) : undefined
  const notes = typeof data.notes === 'string' && data.notes.trim() ? data.notes : undefined
  if (notes && notes.length > 4096) throw new InputError('Notes must be between 1 and 4096 characters.')
  const category = typeof data.category_id === 'string' && data.category_id.trim() ? data.category_id : undefined
  const merchant = typeof data.merchant_id === 'string' && data.merchant_id.trim() ? data.merchant_id : undefined
  // Rails omits a missing tag field. Its multiple select submits an empty value to clear the tags.
  const rawTags = Array.isArray(data.tag_ids) ? data.tag_ids : data.tag_ids === undefined ? [] : [data.tag_ids]
  const tags = rawTags.length ? identifiers(rawTags.filter((tag) => typeof tag !== 'string' || tag.trim())) : undefined
  if (category || merchant || tags) {
    if (selection.some(({ kind }) => kind !== 'transaction' && kind !== 'transfer'))
      throw new InputError('Category, merchant and tags can only be updated for transactions.')
    if (category && !await first(db, `SELECT id FROM categories WHERE id=? AND family_id=${familyId}`, category))
      throw new InputError('Category not found.')
    if (merchant && !await first(db, `SELECT id FROM merchants WHERE id=? AND family_id=${familyId}`, merchant))
      throw new InputError('Merchant not found.')
    if (tags?.length) {
      const valid = await first<{ count: number }>(db, `SELECT COUNT(*) AS count FROM tags WHERE family_id=${familyId}
        AND id IN (SELECT value FROM json_each(?))`, JSON.stringify(tags))
      if (valid?.count !== tags.length) throw new InputError('One or more tags were not found.')
    }
  }
  if (date === undefined && notes === undefined && category === undefined && merchant === undefined && tags === undefined) return 0

  const now = new Date().toISOString()
  const update = ['updated_at=?']
  const values = [now]
  if (date !== undefined) { update.push('date=?'); values.push(date) }
  if (notes !== undefined) { update.push('notes=?'); values.push(notes) }
  if (category !== undefined) {
    update.push('category_locked=CASE WHEN category_id IS NOT ? THEN 1 ELSE category_locked END', 'category_id=?')
    values.push(category, category)
  }
  if (merchant !== undefined) {
    update.push('merchant_locked=CASE WHEN merchant_id IS NOT ? THEN 1 ELSE merchant_locked END', 'merchant_id=?')
    values.push(merchant, merchant)
  }
  const mutations = [sql(db, `UPDATE entries SET ${update.join(',')} WHERE id IN (${selected}) RETURNING id`, ...values, list)]
  if (tags) mutations.push(
    sql(db, `DELETE FROM entry_tags WHERE entry_id IN (${selected})`, list),
    sql(db, `INSERT INTO entry_tags(entry_id,tag_id) SELECT picked.id,t.value FROM (${selected}) picked CROSS JOIN json_each(?) t`,
      list, JSON.stringify(tags)),
  )
  mutations.push(sql(db, `UPDATE entries SET tag_locked=1 WHERE id IN (${selected}) AND kind IN ('transaction','transfer')
    AND tag_locked=0 AND EXISTS(SELECT 1 FROM entry_tags WHERE entry_id=entries.id)`, list))
  const openingAccounts = date ? selection.filter(({ valuation_type }) => valuation_type === 'opening_anchor').map(({ account_id }) => account_id) : []
  if (openingAccounts.length) mutations.push(sql(db, `UPDATE accounts SET (opening_date,opening_balance)=(
    SELECT e.date,e.amount FROM entries e WHERE e.account_id=accounts.id AND e.valuation_type='opening_anchor' ORDER BY e.date,e.id LIMIT 1
  ),updated_at=? WHERE family_id=${familyId} AND id IN (SELECT value FROM json_each(?))`, now, JSON.stringify(openingAccounts)))
  const [changed] = await db.batch([...mutations, touchLedger(db)])
  return changed.results.length
}

export async function saveLabel(db: D1Database, table: 'categories' | 'tags' | 'merchants', input: Input, id?: string) {
  const namespace = table === 'categories' ? 'category' : table === 'tags' ? 'tag' : 'family_merchant'
  const attribute = (key: string) => input[`${namespace}[${key}]`] ?? input[key] ??
    (table === 'merchants' ? input[`merchant[${key}]`] : undefined) ??
    (table === 'categories' && key==='icon' ? input['category[lucide_icon]'] : undefined)
  const name = required(attribute('name'), 'Name')
  const defaultColor = table === 'categories' ? categoryColors[Math.floor(Math.random() * categoryColors.length)] :
    table === 'tags' ? '#e99537' : familyMerchantColors[Math.floor(Math.random() * familyMerchantColors.length)]
  const rawColorValue = attribute('color')
  const rawColor = Array.isArray(rawColorValue) ? rawColorValue.at(-1) : rawColorValue
  let color = table === 'merchants' ? defaultColor : typeof rawColor === 'string' && /^#[0-9a-f]{6}$/i.test(rawColor) ? rawColor : defaultColor
  const key = id ?? crypto.randomUUID()
  const familyScope = `family_id=(SELECT family_id FROM family_preferences WHERE id=1)${table === 'merchants' ? " AND type='FamilyMerchant'" : ''}`
  const existing = await first(db, `SELECT id FROM ${table} WHERE id=? AND ${familyScope}`, key)
  if (id && !existing) throw new InputError('Item not found.', 404)
  const classification = attribute('classification') === 'income' ? 'income' : 'expense'
  const parent = optional(attribute('parent_id'), 'Parent category', 64)
  const icon=table==='categories' ? (optional(attribute('icon'),'Icon',60) ?? 'shapes') : undefined
  const now=new Date().toISOString()
  if (table === 'categories' && parent) {
    const label = await first<Category>(db, "SELECT * FROM categories WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)", parent)
    if (!label || parent === key || label.parent_id || label.classification !== classification)
      throw new InputError('Choose a root category with the same classification.')
    if (await first(db, 'SELECT id FROM categories WHERE parent_id = ? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1) LIMIT 1', key))
      throw new InputError('This category has child categories.')
    color = label.color
  }
  if (table === 'categories') {
    await sql(db, `INSERT INTO categories(id,name,classification,color,parent_id,icon,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,classification=excluded.classification,color=excluded.color,parent_id=excluded.parent_id,
        icon=excluded.icon,updated_at=excluded.updated_at`,key,name,classification,color,parent,icon??'shapes',now,now).run()
  } else if (table === 'tags') {
    await sql(db, `INSERT INTO tags(id,name,color,created_at,updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,color=excluded.color,updated_at=excluded.updated_at`,
    key,name,color,now,now).run()
  } else {
    await sql(db, `INSERT INTO merchants(id,name,color,created_at,updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,color=excluded.color,updated_at=excluded.updated_at`,key,name,color,now,now).run()
  }
  return key
}

export async function deleteLabel(db: D1Database, table: 'categories' | 'tags' | 'merchants', id: string) {
  const familyScope = `family_id=(SELECT family_id FROM family_preferences WHERE id=1)${table === 'merchants' ? " AND type='FamilyMerchant'" : ''}`
  await db.batch([sql(db, `DELETE FROM ${table} WHERE id=? AND ${familyScope}`, id), touchLedger(db)])
}

export function monthValue(value: unknown) {
  return date(required(value, 'Month', 7) + '-01').slice(0, 7)
}

export async function saveBudget(db: D1Database, data: Input) {
  const month = monthValue(data.month)
  const expected = optionalDecimal(data.expected_income,'Expected income')?.toFixed() ?? null
  const spending = optionalDecimal(data.budgeted_spending,'Budgeted spending')?.toFixed() ?? null
  const start=month+'-01',end=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10),now=new Date().toISOString()
  await sql(db, `INSERT INTO budgets(id,month,family_id,start_date,end_date,currency,created_at,updated_at,expected_income,budgeted_spending)
    SELECT ?,?,family_id,?,?,currency,?,?,?,? FROM family_preferences WHERE id=1
    ON CONFLICT(month) DO UPDATE SET expected_income=excluded.expected_income,budgeted_spending=excluded.budgeted_spending,updated_at=excluded.updated_at`,
  crypto.randomUUID(),month,start,end,now,now,expected,spending).run()
  return month
}

export async function saveBudgetCategory(db: D1Database, data: Input) {
  const month = monthValue(data.month)
  const id = required(data.category_id, 'Category', 64)
  const amount = decimal(data.amount).toFixed()
  const category = await first(db, "SELECT id FROM categories WHERE id = ? AND classification = 'expense'", id)
  if (!category) throw new InputError('Select an expense category.')
  const start=month+'-01',end=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5)),0)).toISOString().slice(0,10),now=new Date().toISOString()
  const budget=await first<{id:string}>(db,'SELECT id FROM budgets WHERE month=?',month)
  await db.batch([
    ...(!budget?[sql(db,`INSERT INTO budgets(id,month,family_id,start_date,end_date,currency,created_at,updated_at)
      SELECT ?,?,family_id,?,?,currency,?,? FROM family_preferences WHERE id=1 ON CONFLICT(month) DO NOTHING`,crypto.randomUUID(),month,start,end,now,now)]:[]),
    sql(db, `INSERT INTO budget_categories(id,month,category_id,amount,currency,created_at,updated_at)
      SELECT ?,?,?,?,currency,?,? FROM family_preferences WHERE id=1
      ON CONFLICT(month,category_id) DO UPDATE SET amount=excluded.amount,updated_at=excluded.updated_at`,
      crypto.randomUUID(),month,id,amount,now,now),
  ])
}

export type Security = { id: string; ticker: string; exchange: string; name: string; currency: string }
export async function saveSecurity(db: D1Database, data: Input, id?: string) {
  const name = required(data.name, 'Security name')
  const ticker = required(data.ticker, 'Ticker', 36).toUpperCase()
  const exchange = optional(data.exchange, 'Exchange', 40)?.toUpperCase() ?? ''
  const code = currency(data.currency)
  if (id && !await first(db,'SELECT id FROM securities WHERE id=?',id)) throw new InputError('Security not found.',404)
  await db.batch([
    sql(db, `INSERT INTO securities(id,ticker,exchange,name,currency) VALUES (?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET ticker=excluded.ticker,exchange=excluded.exchange,name=excluded.name,currency=excluded.currency`,
    id ?? crypto.randomUUID(), ticker, exchange, name, code),
    touchLedger(db),
  ])
}

export async function getSecurity(db: D1Database, id: unknown) {
  const security = await first<Security>(db, 'SELECT * FROM securities WHERE id = ?', required(id, 'Security', 64))
  if (!security) throw new InputError('Security not found.', 404)
  return security
}

export function rateStatement(db: D1Database, data: Input) {
  const from = currency(data.from_currency)
  const to = currency(data.to_currency)
  const rate = decimal(data.rate, 'Exchange rate', 16)
  if (from === to || !rate.gt(0)) throw new InputError('Choose two different currencies and an exchange rate greater than zero.')
  return sql(db, `INSERT INTO exchange_rates(from_currency,to_currency,date,rate) VALUES (?,?,?,?)
    ON CONFLICT(from_currency,to_currency,date) DO UPDATE SET rate=excluded.rate`, from, to, date(data.date), rate.toFixed())
}

export async function saveTrade(db: D1Database, data: Input) {
  const [account, timeZone] = await Promise.all([getAccount(db, data.account_id), familyTimeZone(db)])
  if (!['investment', 'crypto'].includes(account.type))
    throw new InputError('Select an investment or crypto account.')
  const day = entryDate(data.date, timeZone)
  const sale = data.side === 'sell'
  const quantity = decimal(data.quantity, 'Quantity', 48).times(sale ? -1 : 1)
  const price = decimal(data.price, 'Trade price', 48)
  const amount = decimal(quantity.times(price).toFixed()).toFixed()
  let ticker: string
  let security: string | SecurityReference
  let existing: Security | null
  if (data.security_id) {
    existing = await getSecurity(db, data.security_id)
    ticker = existing.ticker
    security = existing.id
  } else {
    ticker = required(data.ticker, 'Ticker symbol', 36).toUpperCase()
    const exchange = optional(data.exchange, 'Exchange', 40)?.toUpperCase() ?? ''
    existing = await first<Security>(db, `SELECT * FROM securities WHERE ticker=? ${exchange ? 'AND exchange=?' : ''}
      ORDER BY rowid LIMIT 1`, ticker, ...(exchange ? [exchange] : []))
    security = existing?.id ?? { ticker, exchange }
  }
  const code = currency(data.currency ?? existing?.currency ?? account.currency)
  const name = optional(data.name, 'Name') ?? `${sale ? 'Sell' : 'Buy'} ${quantity.abs().toFixed()} shares of ${ticker}`
  await db.batch([
    ...(typeof security === 'object' ? [sql(db, `INSERT INTO securities(id,ticker,exchange,name,currency) VALUES (?,?,?,?,?)
      ON CONFLICT(ticker,exchange) DO NOTHING`, crypto.randomUUID(), ticker, security.exchange, ticker, code)] : []),
    insertEntry(db, crypto.randomUUID(), { accountId:account.id, date:day, name, amount, currency:code, security, kind:'trade',
      quantity:quantity.toDecimalPlaces(4).toFixed(), price:price.toDecimalPlaces(4).toFixed(), nameLocked:true }),
    touchLedger(db),
  ])
}

export async function updateTradeEntry(db: D1Database, entry: Entry, data: Input) {
  if (data.tradeId !== undefined && data.tradeId !== entry.trade_id) throw new InputError('Trade not found.', 404)
  const changes: Record<string, string | number> = {}
  if (data.name !== undefined) changes.name = required(data.name, 'Name')
  if (data.date !== undefined) changes.date = entryDate(data.date, await familyTimeZone(db))
  if (data.currency !== undefined) changes.currency = currency(data.currency)
  if (data.notes !== undefined) {
    if (typeof data.notes !== 'string' || data.notes.length > 4096) throw new InputError('Notes are too long or invalid.')
    changes.notes = data.notes
  }
  if (data.excluded !== undefined) changes.excluded = Number(!['','0','f','false','off'].includes(String(data.excluded).toLowerCase()))
  const quantity = data.quantity === undefined ? undefined : decimal(data.quantity, 'Quantity', 48)
  const price = data.price === undefined ? undefined : decimal(data.price, 'Trade price', 48)
  const signedQuantity = quantity && price && data.nature === 'inflow' ? quantity.negated() : quantity
  if (signedQuantity) changes.quantity = signedQuantity.toDecimalPlaces(4).toFixed()
  if (price) changes.price = price.toDecimalPlaces(4).toFixed()
  if ((signedQuantity && price) || data.amount !== undefined) {
    changes.amount = decimal(signedQuantity && price ? signedQuantity.times(price).toFixed() : data.amount).toFixed()
    changes.amount_key = amountKey(changes.amount)
  }
  if (!Object.keys(changes).length) return
  changes.updated_at = new Date().toISOString()
  await db.batch([
    sql(db, `UPDATE entries SET ${Object.keys(changes).map((key) => `${key}=?`).join(', ')} WHERE id=? AND kind='trade'`,
      ...Object.values(changes), entry.id),
    touchLedger(db),
  ])
}

export async function saveValuation(db: D1Database, data: Input, id?: string) {
  const account = await getAccount(db, data.account_id)
  const day = entryDate(data.date,await familyTimeZone(db))
  const amount = decimal(data.amount).toFixed()
  const existing = id ? await getEntry(db, id) : await first<Entry>(db, "SELECT * FROM ledger WHERE kind = 'valuation' AND account_id = ? AND date = ?", account.id, day)
  if (existing && existing.kind !== 'valuation') throw new InputError('Valuation not found.', 404)
  if (existing && existing.account_id !== account.id) throw new InputError('Valuation not found.', 404)
  const locked = await first(db, "SELECT id FROM ledger WHERE kind = 'valuation' AND account_id = ? AND date = ? AND id != ?", account.id, day, existing?.id ?? '')
  if (locked) throw new InputError('This account already has a valuation for this date.', 422)
  await db.batch([...valuationStatements(db,account,day,amount,existing ?? undefined,data),touchLedger(db)])
}

export function valuationStatements(db: D1Database, account: Pick<Account,'id'|'currency'|'type'>, day: string, amount: string,
  existing?: Entry, data: Input = {}) {
  const notes = data.notes===undefined ? existing?.notes ?? null : optional(data.notes,'Notes',4096)
  if(existing?.valuation_type==='opening_anchor') {
    const name=optional(data.name ?? existing.name,'Name') ?? openingAnchorName(account.type)
    return [
      sql(db,'UPDATE accounts SET opening_balance=?,opening_date=?,updated_at=? WHERE id=?',amount,day,new Date().toISOString(),account.id),
      sql(db,'UPDATE entries SET date=?,name=?,amount=?,amount_key=?,currency=?,notes=?,updated_at=? WHERE id=?',
        day,name,amount,amountKey(amount),account.currency,notes,new Date().toISOString(),existing.id),
    ]
  }
  const valuationName=account.type==='loan'?'Manual principal update':
    ['property','investment','vehicle','crypto','other_asset'].includes(account.type)?'Manual value update':'Manual balance update'
  return existing ? [sql(db, `UPDATE entries SET date=?,name=?,amount=?,amount_key=?,currency=?,notes=?,updated_at=? WHERE id=?`,
    day,optional(data.name ?? existing.name,'Name') ?? valuationName,amount,amountKey(amount),account.currency,notes,new Date().toISOString(),existing.id)] :
    [insertEntry(db, crypto.randomUUID(), { accountId: account.id, date: day,
      name: optional(data.name, 'Name') ?? valuationName, amount, currency: account.currency, notes,
      kind: 'valuation',valuationType:'reconciliation' })]
}

export async function updateCurrentBalance(db:D1Database, accountId:string, currentBalance:string, targetBalance:unknown) {
  const account = await getAccount(db,accountId)
  const target = decimal(targetBalance).toFixed()
  const statements = await currentBalanceStatements(db,account,currentBalance,target,await familyTimeZone(db))
  await db.batch([...statements,touchLedger(db)])
}

export async function currentBalanceStatements(db:D1Database, account:Account, currentBalance:string, target:string, timeZone:string) {
  if (account.type === 'depository' || account.type === 'credit_card') {
    const hasReconciliation = await first(db,"SELECT id FROM ledger WHERE account_id=? AND kind='valuation' AND valuation_type='reconciliation' LIMIT 1",account.id)
    if (!hasReconciliation) {
      const opening = await first<Entry>(db,"SELECT * FROM ledger WHERE account_id=? AND kind='valuation' AND valuation_type='opening_anchor' ORDER BY date,id LIMIT 1",account.id)
      const openingBalance = decimal(new Money(opening?.amount ?? '0').plus(new Money(target).minus(currentBalance)).toFixed()).toFixed()
      if (opening) return new Money(openingBalance).eq(opening.amount) ? [] : valuationStatements(db,account,opening.date,openingBalance,opening)
      const oldest = await first<{day:string|null}>(db,'SELECT MIN(date) AS day FROM ledger WHERE account_id=?',account.id)
      const defaultDate = defaultOpeningDate(timeZone)
      const previousDay = oldest?.day ? shiftDate(oldest.day,-1) : defaultDate
      const openingDate = previousDay < defaultDate ? previousDay : defaultDate
      const data = accountInput({opening_balance:openingBalance,opening_date:openingDate},account,timeZone)
      return [
        sql(db,'UPDATE accounts SET opening_balance=?,opening_date=?,updated_at=? WHERE id=?',openingBalance,openingDate,new Date().toISOString(),account.id),
        openingAnchorStatement(db,account.id,data,account.import_id ?? null),
      ]
    }
  }
  const day = today(timeZone)
  const valuation = await first<Entry>(db,"SELECT * FROM ledger WHERE account_id=? AND kind='valuation' AND date=?",account.id,day)
  if (valuation?.currency === account.currency && new Money(valuation.amount).eq(target)) return []
  return valuationStatements(db,account,day,target,valuation ?? undefined)
}
