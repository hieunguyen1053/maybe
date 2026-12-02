import { familyTimeZone, familyToday, first, InputError, optional, required, rows, sql, date, touchLedger, today } from '../models/application_record'
import { shiftDate } from '../models/period'
import { accountInput, allAccounts, destroyAccount, getAccount, insertAccount, insertEntry, openingAnchorStatement, type Account, type Category, type Entry, type Security, type Merchant } from '../models/ledger'
import { currency, decimal, Money } from '../../lib/money'
import { isFamilyExportMessage, processFamilyExport, scheduleFamilyExports } from './family_data_export_job'
import { actionsFor, matchesRule, type Rule } from '../models/rule'
import { enrich } from '../models/provider/openai'
import { autoMatchImportedTransfers } from '../models/transfer/matcher'
import type { Bindings, JobMessage } from '../../config/worker_types'

export const importKinds = {
  transactions: 'Transactions', trades: 'Portfolio trades', accounts: 'Accounts',
  mint: 'Mint',
} as const
export type ImportKind = keyof typeof importKinds
export const fieldsByKind = {
  transactions: ['date', 'amount', 'name', 'currency', 'category', 'tags', 'account', 'notes', 'entity_type'],
  mint: ['date', 'amount', 'name', 'currency', 'category', 'tags', 'account', 'notes', 'entity_type'],
  trades: ['date', 'ticker', 'exchange_operating_mic', 'currency', 'qty', 'price', 'name', 'account'],
  accounts: ['entity_type', 'name', 'amount', 'currency'],
} satisfies Record<ImportKind, string[]>
export const mandatory = {
  transactions: ['date', 'amount'], mint: ['date', 'amount'],
  trades: ['date', 'ticker', 'qty', 'price'], accounts: ['entity_type', 'name', 'amount'],
} satisfies Record<ImportKind, string[]>

export type ImportRow = {
  id: string; kind: ImportKind; filename: string; headers: string; mapping: string; account_id: string | null
  status: 'draft' | 'processing' | 'complete' | 'reverting' | 'failed'; failure_kind:'import'|'revert'|null
  row_count: number; processed: number; error: string | null; created_at: string
}
type DraftRow = { position: number; cells: string }
type Input = Record<string, unknown>
type Job = { id: string; kind: 'import' | 'revert' | 'rule' | 'rebuild' | 'account_delete'; ref: string; payload: string | null; cursor: string; attempts: number }

export async function getImport(db: D1Database, id: string) {
  const record = await first<ImportRow>(db, 'SELECT * FROM imports WHERE id = ?', id)
  if (!record) throw new InputError('Import not found.', 404)
  return record
}

export const csvDateFormats = [
  ['MM-DD-YYYY','%m-%d-%Y'],['DD.MM.YYYY','%d.%m.%Y'],['DD-MM-YYYY','%d-%m-%Y'],
  ['YYYY-MM-DD','%Y-%m-%d'],['DD/MM/YYYY','%d/%m/%Y'],['YYYY/MM/DD','%Y/%m/%d'],
  ['MM/DD/YYYY','%m/%d/%Y'],['D/MM/YYYY','%e/%m/%Y'],['YYYY.MM.DD','%Y.%m.%d'],
]

export const templateForKind: Record<ImportKind,string> = {
  transactions: 'date*,amount*,name,currency,category,tags,account,notes\r\n05/15/2024,-45.99,Grocery Store,USD,Food,groceries|essentials,Checking Account,Monthly grocery run\r\n05/16/2024,1500.00,Salary,,Income,,Main Account,\r\n05/17/2024,-12.50,Coffee Shop,,,coffee,,\r\n',
  trades: 'date*,ticker*,exchange_operating_mic,currency,qty*,price*,account,name\r\n05/15/2024,AAPL,XNAS,USD,10,150.00,Trading Account,Apple Inc. Purchase\r\n05/16/2024,GOOGL,XNAS,USD,-5,2500.00,Investment Account,Alphabet Inc. Sale\r\n',
  accounts: 'Account type*,Name*,Balance*,Currency\r\nDepository,Main Checking Account,1000.00,VND\r\nSavings,Emergency Fund,5000.00,VND\r\nCredit Card,Rewards Card,-500.00,VND\r\n',
  mint: 'Date,Amount,Account Name,Description,Category,Labels,Currency,Notes,Transaction Type\r\n01/01/2024,-8.55,Checking,Starbucks,Food & Drink,Coffee|Breakfast,VND,Morning coffee,debit\r\n04/15/2024,2000,Savings,Paycheck,Income,,VND,Bi-weekly salary,credit\r\n',
}

export async function importValues(db: D1Database, record: ImportRow) {
  const headers = JSON.parse(record.headers) as string[]
  const mapping = JSON.parse(record.mapping) as Record<string,number>
  const options = new Set([
    ...(['transactions','mint'].includes(record.kind) ? ['category','tags'] : []),
    ...(['transactions','mint','trades'].includes(record.kind) && !record.account_id ? ['account'] : []),
    ...(['accounts','transactions','mint'].includes(record.kind) && 'entity_type' in mapping ? ['entity_type'] : []),
  ].filter((key) => key in mapping))
  const unique = new Map([...options].map((key) => [key,new Set<string>()]))
  let cursor=0
  for (;;) {
    const page=await rows<DraftRow>(db,'SELECT position,cells FROM import_rows WHERE import_id=? AND position>? ORDER BY position LIMIT 250',record.id,cursor)
    for(const line of page){
      const cells=JSON.parse(line.cells) as string[]
      for(const key of options){
        const value=(cells[mapping[key]] ?? '').trim()
        if(!value) continue
        if(key==='tags') value.split('|').map((tag)=>tag.trim()).filter(Boolean).forEach((tag)=>unique.get(key)!.add(tag))
        else unique.get(key)!.add(value)
      }
    }
    if(page.length<250) break
    cursor=page.at(-1)!.position
  }
  const accounts=await allAccounts(db)
  const categories=await rows<Category>(db,'SELECT * FROM categories')
  const tags=await rows<{id:string;name:string;color:string}>(db,'SELECT id,name,color FROM tags')
  const types=['depository','investment','property','vehicle','crypto','other_asset','credit_card','loan','other_liability']
  const accountTypes=types.map((type)=>({id:type,name:({depository:'Depository',investment:'Investment',property:'Property',vehicle:'Vehicle',crypto:'Crypto',other_asset:'OtherAsset',credit_card:'CreditCard',loan:'Loan',other_liability:'OtherLiability'} as Record<string,string>)[type]}))
  return { headers, values:Object.fromEntries([...unique].map(([key,set])=>[key,[...set].sort()])),accounts,categories,tags,accountTypes }
}

export function draftRows(db: D1Database, id: string, page = 1) {
  return rows<DraftRow>(db, 'SELECT position,cells FROM import_rows WHERE import_id = ? ORDER BY position LIMIT 20 OFFSET ?', id, (page - 1) * 20)
}

export function importMapKey(field: string, value: string) {
  const encoded = [...new TextEncoder().encode(value)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return `resource_${field}_${encoded}`
}

function mappedResource(resources: Record<string, Record<string, string>>, field: string, value: string | undefined) {
  if (!value) return undefined
  const prefix = `resource_${field}_`
  return resources[field]?.[importMapKey(field, value).slice(prefix.length)]
}

export async function createImport(db: D1Database, owner: string, kind: ImportKind) {
  const id = crypto.randomUUID()
  await sql(db, "INSERT INTO imports(id,owner_id,kind,filename,headers) VALUES (?,?,?,?, '[]')", id, owner, kind, 'import.csv').run()
  return id
}

export async function configureImport(db: D1Database, id: string, data: Input) {
  const record = await getImport(db, id)
  if (record.status !== 'draft') throw new InputError('This import is not a draft.', 409)
  const headers = JSON.parse(record.headers) as string[]
  const mapping = JSON.parse(record.mapping) as Record<string, any>
  for (const field of fieldsByKind[record.kind]) {
    const value = data['map_' + field]
    if (value === undefined) continue
    if (value === '') { delete mapping[field]; continue }
    const index = Number(value)
    if (!Number.isInteger(index) || !headers[index]) throw new InputError('Select a valid CSV column.')
    mapping[field] = index
  }
  for (const field of mandatory[record.kind]) if (!(field in mapping)) throw new InputError('Select a column for ' + field + '.')
  const account = optional(data.account_id, 'Account', 64)
  if (['transactions', 'mint', 'trades'].includes(record.kind) && !account && !('account' in mapping))
    throw new InputError('Select an account or map an account column.')
  if (account && !await first(db, 'SELECT id FROM visible_accounts WHERE id=?', account)) throw new InputError('Account not found.', 404)
  const prior=mapping.__configuration??{}
  const configuration={
    dateFormat:data.date_format??prior.dateFormat??(await first<{date_format:string}>(db,'SELECT date_format FROM family_preferences WHERE id=1'))?.date_format??'%m-%d-%Y',
    numberFormat:data.number_format??prior.numberFormat??'1,234.56',
    signageConvention:data.signage_convention??prior.signageConvention??'inflows_positive',
    amountTypeStrategy:record.kind==='transactions'?data.amount_type_strategy??prior.amountTypeStrategy??'signed_amount':'signed_amount',
    amountTypeInflowValue:data.amount_type_inflow_value??prior.amountTypeInflowValue??'',
  }
  if(!csvDateFormats.some(([,format])=>format===configuration.dateFormat)) throw new InputError('Select a valid date format.')
  if(!['1,234.56','1.234,56','1 234,56','1,234'].includes(String(configuration.numberFormat))) throw new InputError('Select a valid number format.')
  if(['transactions','mint','trades'].includes(record.kind)&&!['inflows_positive','inflows_negative'].includes(String(configuration.signageConvention)))
    throw new InputError('Select a valid amount type.')
  if(record.kind==='transactions'&&!['signed_amount','custom_column'].includes(String(configuration.amountTypeStrategy)))
    throw new InputError('Select a valid amount type strategy.')
  if(record.kind==='transactions'&&configuration.amountTypeStrategy==='custom_column') {
    if(!('entity_type' in mapping)||!configuration.amountTypeInflowValue) throw new InputError('Choose an amount type column and income value.')
    const values=await importValues(db,{...record,mapping:JSON.stringify(mapping)})
    if(!values.values.entity_type?.includes(String(configuration.amountTypeInflowValue)))
      throw new InputError('Select an income value found in the mapped CSV column.')
  }
  mapping.__configuration=configuration
  await sql(db, "UPDATE imports SET mapping=?,account_id=? WHERE id=? AND status='draft'",
    JSON.stringify(mapping), account, id).run()
}

export async function setImportFile(db: D1Database, id: string, input: Input) {
  const headers = csvHeaders(input.headers)
  await db.batch([
    sql(db, "DELETE FROM import_rows WHERE import_id=? AND EXISTS(SELECT 1 FROM imports WHERE id=? AND status='draft')", id, id),
    sql(db, "UPDATE imports SET filename=?,headers=?,row_count=0,mapping='{}' WHERE id=? AND status='draft'",
      required(input.filename, 'Filename'), JSON.stringify(headers), id),
  ])
}

export async function createDraft(db: D1Database, owner: string, input: Input) {
  const kind = required(input.kind, 'Import type', 30)
  if (!Object.hasOwn(importKinds, kind)) throw new InputError('Invalid import type.')
  const headers = csvHeaders(input.headers)
  const id = crypto.randomUUID()
  await sql(db, 'INSERT INTO imports(id,owner_id,kind,filename,headers) VALUES (?,?,?,?,?)',
    id, owner, kind, required(input.filename, 'Filename'), JSON.stringify(headers)).run()
  return id
}

function csvHeaders(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.some((header) => typeof header !== 'string'))
    throw new InputError('CSV must have headers and at least one row of data.')
  // Rails accepts blank and repeated labels. The importer addresses fields by
  // their selected column, so retaining the original labels is safe here.
  return value as string[]
}

export async function appendDraft(db: D1Database, id: string, input: Input) {
  const record = await getImport(db, id)
  if (record.status !== 'draft') throw new InputError('This import is not a draft.', 409)
  const start = Number(input.start)
  if (!Number.isInteger(start) || start < 1 || !Array.isArray(input.rows) || !input.rows.length ||
    input.rows.length > 50)
    throw new InputError('CSV batch is invalid.')
  const headerCount = JSON.parse(record.headers).length
  const normalized = input.rows.map((cells, index) => {
    if (!Array.isArray(cells) || cells.some((value) => typeof value !== 'string'))
      throw new InputError(`Row ${start + index} has invalid data or the wrong number of columns.`)
    // Rails' CSV parser allows short and long rows. Named column lookups return
    // nil for missing cells and ignore values beyond the header list.
    return { position: start + index, cells: Array.from({ length: headerCount }, (_, column) => cells[column] ?? '') }
  })
  const serialized = JSON.stringify(normalized)
  if (new TextEncoder().encode(serialized).byteLength > 350_000)
    throw new InputError('CSV batch is too large.', 413)
  await db.batch([
    sql(db, `INSERT INTO import_rows(import_id,position,cells)
      SELECT ?,json_extract(value,'$.position'),json_extract(value,'$.cells') FROM json_each(?)
      WHERE EXISTS(SELECT 1 FROM imports WHERE id = ? AND status = 'draft')
      ON CONFLICT(import_id,position) DO UPDATE SET cells = excluded.cells`, id, serialized, id),
    sql(db, 'UPDATE imports SET row_count = (SELECT COUNT(*) FROM import_rows WHERE import_id = ?) WHERE id = ? AND status = ?', id, id, 'draft'),
  ])
}

export async function setDraftRow(db: D1Database, id: string, position: number, data: Input) {
  const record = await getImport(db, id)
  const existing = await first<DraftRow>(db, 'SELECT * FROM import_rows WHERE import_id = ? AND position = ?', id, position)
  if (!existing) throw new InputError('Row not found.', 404)
  const length = JSON.parse(record.headers).length
  const cells=JSON.parse(existing.cells) as string[]
  return appendDraft(db, id, { start: position, rows: [Array.from({ length }, (_, index) => data['cell_' + index] ?? cells[index] ?? '')] })
}

async function enqueue(env: Bindings, id: string) {
  try { await env.JOBS.send({ id }) } catch {
    // The pending D1 job remains available for the next scheduled delivery.
    console.warn('Queue unavailable; scheduled dispatch will retry', { job: id })
  }
}

function newRuleSyncJob(db:D1Database,ref:string) {
  const id=crypto.randomUUID()
  return {id,statement:sql(db,"INSERT INTO jobs(id,kind,ref,payload) VALUES (?,'rebuild',?,'{\"kind\":\"rule_sync\"}')",id,ref)}
}

function newRuleJob(db:D1Database,rule:Rule) {
  const id=crypto.randomUUID()
  return {id,statement:sql(db,"INSERT INTO jobs(id,kind,ref,payload) VALUES (?,'rule',?,?)",
    id,rule.id,JSON.stringify({rule,ignoreAttributeLocks:false}))}
}

async function ruleSyncStep(env:Bindings,job:Job) {
  const db=env.DB
  const rules=await rows<Rule>(db,'SELECT * FROM rules WHERE active=1 AND id>? ORDER BY id LIMIT 20',job.cursor)
  if(!rules.length) {
    await complete(db,job.id).run()
    return false
  }
  const ruleJobs=rules.map((rule)=>newRuleJob(db,rule))
  await db.batch([...ruleJobs.map(({statement})=>statement),continueAt(db,job.id,rules[rules.length-1].id)])
  for(const {id} of ruleJobs) await enqueue(env,id)
  return true
}

export async function scheduleAccountDeletion(env: Bindings, accountId: string) {
  const db = env.DB
  const account = await getAccount(db, accountId)
  const importDependent = await first(db, `SELECT i.id FROM imports i
    WHERE i.account_id = ? AND i.status IN ('processing','reverting') LIMIT 1`, account.id)
  if (importDependent) throw new InputError('This account has an import in progress.', 409)

  const jobId = crypto.randomUUID()
  const result = await db.batch([
    sql(db, "UPDATE accounts SET deletion_status='pending_deletion',status='pending_deletion',updated_at=? WHERE id=? AND deletion_status='active'", new Date().toISOString(),account.id),
    sql(db, `INSERT INTO jobs(id,kind,ref,payload)
      SELECT ?, 'account_delete', id, ? FROM accounts WHERE id=? AND deletion_status='pending_deletion'`, jobId,
      JSON.stringify({previous_status:account.status}),account.id),
    touchLedger(db),
  ])
  if (result[0].meta.changes !== 1 || result[1].meta.changes !== 1)
    throw new InputError('Account deletion is already scheduled.', 409)
  await enqueue(env, jobId)
}

export async function submitImport(env: Bindings, id: string, data: Input) {
  const db = env.DB
  const record = await getImport(db, id)
  if(record.status==='failed'&&record.failure_kind==='revert') throw new InputError('Retry the revert operation for this import.')
  if (!['draft', 'failed'].includes(record.status) || !record.row_count)
    throw new InputError('A draft with data is required to start an import.', 409)
  if (record.row_count > (record.kind==='accounts'?50:10000)) throw new InputError(`This import exceeds the maximum row count of ${record.kind==='accounts'?50:10000}.`)
  const headers = JSON.parse(record.headers) as string[]
  const mapping = JSON.parse(record.mapping) as Record<string,any>
  for (const field of fieldsByKind[record.kind]) {
    const value = data['map_' + field]
    if (value === undefined) continue
    if (value === '') { delete mapping[field]; continue }
    const index = Number(value)
    if (!Number.isInteger(index) || !headers[index]) throw new InputError('Select a valid CSV column.')
    mapping[field] = index
  }
  for (const field of mandatory[record.kind]) if (!(field in mapping)) throw new InputError('Select a column for ' + field + '.')
  const account = data.account_id === undefined ? record.account_id : optional(data.account_id, 'Account', 64)
  if (['transactions', 'mint', 'trades'].includes(record.kind) && !account && !('account' in mapping))
    throw new InputError('Select an account or map the account column.')
  if (account && !await first(db, 'SELECT id FROM visible_accounts WHERE id = ?', account))
    throw new InputError('Account not found.', 404)
  const resourceFields = ['category','tags','account','entity_type']
  const resources = Object.fromEntries(resourceFields.map((field) => [field,Object.fromEntries(Object.entries(data)
    .filter(([key,value]) => key.startsWith('resource_'+field+'_') && typeof value === 'string')
    .map(([key,value]) => [key.slice(('resource_'+field+'_').length),value]))]))
  const configuration = {
    numberFormat: data.number_format ?? mapping.__configuration?.numberFormat ?? mapping.__number_format ?? '1,234.56',
    dateFormat: data.date_format ?? mapping.__configuration?.dateFormat ?? mapping.__date_format ??
      (await first<{date_format:string}>(db,'SELECT date_format FROM family_preferences WHERE id=1'))?.date_format ?? '%m-%d-%Y',
    amountTypeStrategy: record.kind === 'transactions'
      ? data.amount_type_strategy ?? mapping.__configuration?.amountTypeStrategy ?? mapping.__amount_type_strategy ?? 'signed_amount'
      : 'signed_amount',
    signageConvention: data.signage_convention ?? mapping.__configuration?.signageConvention ?? mapping.__signage_convention ?? 'inflows_positive',
    amountTypeInflowValue: data.amount_type_inflow_value ?? mapping.__configuration?.amountTypeInflowValue ?? mapping.__amount_type_inflow_value ?? '',
  }
  if (!['1,234.56','1.234,56','1 234,56','1,234'].includes(String(configuration.numberFormat)))
    throw new InputError('Select a valid number format.')
  if (!csvDateFormats.some(([,format]) => format === configuration.dateFormat)) throw new InputError('Select a valid date format.')
  if (!['inflows_positive','inflows_negative'].includes(String(configuration.signageConvention))) throw new InputError('Select a valid amount type.')
  if (record.kind === 'transactions' && !['signed_amount','custom_column'].includes(String(configuration.amountTypeStrategy)))
    throw new InputError('Select a valid amount type strategy.')
  if (record.kind === 'transactions' && configuration.amountTypeStrategy === 'custom_column' &&
      (!('entity_type' in mapping) || !configuration.amountTypeInflowValue))
    throw new InputError('Choose an amount type column and income value.')
  if (record.kind === 'transactions' && configuration.amountTypeStrategy === 'custom_column') {
    const values = await importValues(db,{...record,mapping:JSON.stringify(mapping)})
    if (!values.values.entity_type?.includes(String(configuration.amountTypeInflowValue)))
      throw new InputError('Select an income value found in the mapped CSV column.')
  }
  mapping.__resources = resources
  mapping.__configuration = configuration
  const validation=await inspectImportRows(db,{...record,mapping:JSON.stringify(mapping)},1,true)
  if(validation.invalidCount) throw new InputError(`Fix ${validation.invalidCount} invalid CSV rows in Clean before confirming.`)
  const jobId = crypto.randomUUID()
  await db.batch([
    sql(db, 'DELETE FROM entries WHERE import_id = ? AND EXISTS(SELECT 1 FROM imports WHERE id = ? AND status = ?)', id, id, 'failed'),
    sql(db, 'DELETE FROM accounts WHERE import_id = ? AND EXISTS(SELECT 1 FROM imports WHERE id = ? AND status = ?)', id, id, 'failed'),
    sql(db, 'DELETE FROM import_rates WHERE import_id = ? AND EXISTS(SELECT 1 FROM imports WHERE id = ? AND status = ?)', id, id, 'failed'),
    sql(db, 'DELETE FROM import_prices WHERE import_id = ? AND EXISTS(SELECT 1 FROM imports WHERE id = ? AND status = ?)', id, id, 'failed'),
    sql(db, `INSERT INTO jobs(id,kind,ref,payload) SELECT ?,'import',id,? FROM imports WHERE id=? AND status IN ('draft','failed')`,
      jobId, JSON.stringify(configuration), id),
    sql(db, `UPDATE imports SET mapping=?,account_id=?,status='processing',failure_kind=NULL,processed=0,error=NULL
      WHERE id=? AND EXISTS(SELECT 1 FROM jobs WHERE id=?)`, JSON.stringify(mapping), account, id, jobId),
  ])
  await enqueue(env, jobId)
}

export async function revertImport(env: Bindings, id: string) {
  const jobId = crypto.randomUUID()
  const db = env.DB
  const record = await getImport(db, id)
  const retrying=record.status==='failed'&&record.failure_kind==='revert'
  if (record.status !== 'complete'&&!retrying) throw new InputError('Only completed or failed reverts can be reverted.', 409)
  if (record.kind === 'accounts' && await first(db, `SELECT e.id FROM entries e JOIN accounts a ON a.id=e.account_id
    WHERE a.import_id=? AND e.import_id IS NOT ? LIMIT 1`, id, id))
    throw new InputError('Imported accounts have other transactions. Move or delete them before reverting this import.', 409)
  await db.batch([
    sql(db, "INSERT INTO jobs(id,kind,ref) SELECT ?,'revert',id FROM imports WHERE id=? AND (status='complete' OR (status='failed' AND failure_kind='revert'))", jobId, id),
    sql(db, "UPDATE imports SET status='reverting',failure_kind=NULL WHERE id=? AND EXISTS(SELECT 1 FROM jobs WHERE id=?)", id, jobId),
    touchLedger(db),
  ])
  await enqueue(env, jobId)
}

function validateImportDate(parsed:string,current=today()) {
  const cutoffYear=String(Number(current.slice(0,4))-30)
  const monthDay=current.slice(4)==='-02-29'?'-02-28':current.slice(4)
  const minimum=cutoffYear+monthDay
  if(parsed<minimum||parsed>current) throw new InputError(`Date must be between ${minimum} and ${current}.`)
  return parsed
}

export function importDate(raw: unknown, format='%m/%d/%Y',current=today()) {
  if (typeof raw !== 'string') return validateImportDate(date(raw),current)
  const trimmed = raw.trim()
  const keys:string[]=[]
  const tokens:Record<string,{key:string;pattern:string}>={
    '%Y':{key:'year',pattern:'(\\d{4})'},'%m':{key:'month',pattern:'(\\d{1,2})'},
    '%d':{key:'day',pattern:'(\\d{1,2})'},'%e':{key:'day',pattern:'\\s?(\\d{1,2})'},
  }
  let pattern='^'
  for(let index=0;index<format.length;) {
    if(format[index]==='%') {
      const token=format.slice(index,index+2),parsed=tokens[token]
      if(!parsed||keys.includes(parsed.key)) throw new InputError('Select a valid date format.')
      keys.push(parsed.key);pattern+=parsed.pattern;index+=2
    } else {
      pattern+=format[index].replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
      index++
    }
  }
  pattern+='$'
  const match = new RegExp(pattern).exec(trimmed)
  if(!match) throw new InputError('Date does not match the selected date format.')
  const values: Record<string,string> = {}
  for(const [index,key] of keys.entries()) values[key]=match[index+1].trim()
  return validateImportDate(date(`${values.year}-${values.month.padStart(2,'0')}-${values.day.trim().padStart(2,'0')}`),current)
}

function importAmount(value: unknown, format: string, label?: string, scale = 4) {
  if (typeof value !== 'string') return decimal(value, label, scale)
  const cleaned = value.trim().replace(/[^\d,.-]/g,'')
  const normalized = format === '1.234,56' ? cleaned.replaceAll('.','').replace(',','.')
    : format === '1 234,56' ? value.trim().replace(/[^\d,.-]/g,'').replaceAll(',','.')
    : format === '1,234' ? value.trim().replace(/[^\d,-]/g,'').replaceAll(',','')
    : cleaned.replaceAll(',','')
  return decimal(normalized, label, scale)
}

export type ValidatedImportDraftRow=DraftRow&{errors:string[]}
export type ImportValidationPage={rows:ValidatedImportDraftRow[];invalidCount:number;totalPages:number}

function importRowErrors(record:ImportRow,cells:string[],current=today()) {
  const mapping=JSON.parse(record.mapping) as Record<string,any>
  const configuration=mapping.__configuration??{}
  const value=(field:string)=>typeof mapping[field]==='number'?(cells[mapping[field]]??'').trim():''
  const errors:string[]=[]
  for(const field of mandatory[record.kind]) if(!value(field)) errors.push(`${field} is required.`)
  if(record.kind!=='accounts'&&value('date')) {
    try { importDate(value('date'),String(configuration.dateFormat??'%m-%d-%Y'),current) }
    catch(error) { errors.push(error instanceof Error?error.message:'Date is invalid.') }
  }
  if(record.kind==='transactions'||record.kind==='mint'||record.kind==='accounts') {
    if(value('amount')) try { importAmount(value('amount'),String(configuration.numberFormat??'1,234.56'),'Amount') }
    catch(error) { errors.push(error instanceof Error?error.message:'Amount is invalid.') }
  }
  if(record.kind==='trades') {
    try {
      if(value('qty')) importAmount(value('qty'),String(configuration.numberFormat??'1,234.56'),'Quantity')
      if(value('price')) importAmount(value('price'),String(configuration.numberFormat??'1,234.56'),'Price')
    } catch(error) { errors.push(error instanceof Error?error.message:'Trade quantity or price is invalid.') }
  }
  if(value('currency')) {
    try { currency(value('currency')) }
    catch(error) { errors.push(error instanceof Error?error.message:'Currency is invalid.') }
  }
  return [...new Set(errors)]
}

export async function inspectImportRows(db:D1Database,record:ImportRow,page=1,errorsOnly=false):Promise<ImportValidationPage> {
  const current=await familyToday(db)
  const pageSize=20,offset=(page-1)*pageSize
  const preview=errorsOnly?[]:await draftRows(db,record.id,page)
  const previewPositions=new Set(preview.map(({position})=>position))
  const visible:ValidatedImportDraftRow[]=[]
  let invalidCount=0,cursor=0
  for(;;) {
    const batch=await rows<DraftRow>(db,'SELECT position,cells FROM import_rows WHERE import_id=? AND position>? ORDER BY position LIMIT 250',record.id,cursor)
    for(const row of batch) {
      const errors=importRowErrors(record,JSON.parse(row.cells) as string[],current)
      if(errors.length) {
        if(errorsOnly&&invalidCount>=offset&&invalidCount<offset+pageSize) visible.push({...row,errors})
        else if(!errorsOnly&&previewPositions.has(row.position)) visible.push({...row,errors})
        invalidCount++
      } else if(!errorsOnly&&previewPositions.has(row.position)) visible.push({...row,errors:[]})
    }
    if(batch.length<250) break
    cursor=batch.at(-1)!.position
  }
  return {rows:visible,invalidCount,totalPages:Math.max(1,Math.ceil((errorsOnly?invalidCount:record.row_count)/pageSize))}
}

async function importStep(env: Bindings, job: Job) {
  const db = env.DB
  const record = await getImport(db, job.ref)
  const timeZone=await familyTimeZone(db)
  const todayDate=today(timeZone)
  const chunk = await rows<DraftRow>(db,
    'SELECT position,cells FROM import_rows WHERE import_id = ? AND position > ? ORDER BY position LIMIT 15', job.ref, Number(job.cursor || 0))
  if (!chunk.length) {
    if (record.kind === 'transactions' || record.kind === 'mint') await autoMatchImportedTransfers(db,record.id)
    const syncJob=await first(db,'SELECT id FROM rules WHERE active=1 LIMIT 1') ? newRuleSyncJob(db,'import:'+record.id) : undefined
    await db.batch([
      sql(db, "UPDATE imports SET status='complete' WHERE id=?", record.id), complete(db, job.id), touchLedger(db),
      ...(syncJob?[syncJob.statement]:[]),
    ])
    if(syncJob) await enqueue(env,syncJob.id)
    return false
  }
  const mapping = JSON.parse(record.mapping) as Record<string, any>
  const columns = Object.fromEntries(Object.entries(mapping).filter(([,value]) => typeof value === 'number')) as Record<string,number>
  const configuration = job.payload ? JSON.parse(job.payload) : {}
  const resources = configuration.resources ?? mapping.__resources ?? {}
  const format = configuration.numberFormat ?? mapping.__configuration?.numberFormat ?? '1,234.56'
  const dateFormat = configuration.dateFormat ?? mapping.__configuration?.dateFormat ?? '%m-%d-%Y'
      const [accounts, security, categories, merchants, availableTagList, preference] = await Promise.all([
    allAccounts(db), rows<Security>(db, 'SELECT * FROM securities'),
    rows<Category>(db, 'SELECT * FROM categories'), rows<Merchant>(db, 'SELECT * FROM merchants'), rows<{id:string;name:string;color:string}>(db,'SELECT id,name,color FROM tags'),
    first<{currency:string}>(db,'SELECT currency FROM family_preferences WHERE id=1'),
  ])
  const defaultCurrency = preference?.currency ?? 'VND'
  const statements = chunk.flatMap((item) => {
    try {
      const cells = JSON.parse(item.cells) as string[]
      const data = Object.fromEntries(Object.entries(columns).map(([field, index]) => [field, cells[index]?.trim() || undefined]))
      const id = record.id + ':' + item.position
      if (record.kind === 'accounts') {
        const selected = mappedResource(resources,'entity_type',data.entity_type) ?? ''
        const accountableTypes: Record<string,string> = { Depository:'depository', Checking:'depository', Savings:'depository', Investment:'investment',
          Property:'property', Vehicle:'vehicle', Crypto:'crypto', OtherAsset:'other_asset', CreditCard:'credit_card', 'Credit Card':'credit_card',
          Loan:'loan', OtherLiability:'other_liability' }
        const type = accountableTypes[selected] ?? selected
        if (!['depository','investment','property','vehicle','crypto','other_asset','credit_card','loan','other_liability'].includes(type))
          throw new InputError('Select an accountable type for ' + (data.entity_type ?? 'this row') + '.')
        const amount = importAmount(data.amount,format,'Balance')
        const account = accountInput({ name:required(data.name,'Account name'),type,currency:data.currency ?? defaultCurrency,
          opening_balance:amount.toFixed(),opening_date:shiftDate(todayDate,-365*2) },undefined,timeZone)
        return [insertAccount(db,id,account,record.id),openingAnchorStatement(db,id,account,record.id)]
      }
      const candidates = security.filter((s) => s.ticker.toUpperCase() === data.ticker?.toUpperCase() &&
        (!(data.exchange_operating_mic ?? '') || (data.exchange_operating_mic ?? '').toUpperCase() === s.exchange))
      let instrument = candidates.length === 1 ? candidates[0] : undefined
      const rowStatements: D1PreparedStatement[] = []
      let account = record.account_id ? accounts.find((a) => a.id === record.account_id) : undefined
      const accountName = data.account?.trim()
      if (!account && accountName) {
        const selected = mappedResource(resources,'account',accountName)
        if (selected && selected !== '__new__') account = accounts.find((candidate) => candidate.id === selected)
        if (!account) account = accounts.find((candidate) => candidate.name.toLowerCase() === accountName.toLowerCase())
        if (!account && (selected === '__new__' || !selected)) {
          const id = record.id + ':account:' + Buffer.from(accountName).toString('hex')
          const accountData=accountInput({ name:accountName,type:'depository',currency:currency(data.currency ?? defaultCurrency),opening_balance:'0',opening_date:shiftDate(todayDate,-365*2) },undefined,timeZone)
          rowStatements.push(insertAccount(db,id,accountData,record.id))
          rowStatements.push(openingAnchorStatement(db,id,accountData,record.id))
          const importedAccount = { ...accountData, id, opening_balance:accountData.openingBalance, opening_date:accountData.openingDate } as unknown as Account
          account = importedAccount
          accounts.push(importedAccount)
        }
      }
      if (!account) throw new InputError('Select or create an account for this row.')
      const day = importDate(data.date,dateFormat,todayDate)
      if (record.kind === 'trades') {
        if (!['investment', 'crypto'].includes(account.type)) throw new InputError('Select an investment account.')
        if (candidates.length > 1) throw new InputError('More than one security has this ticker. Include its exchange code.')
        if (!instrument) {
          const ticker=required(data.ticker,'Ticker',36).toUpperCase()
          const exchange=optional(data.exchange_operating_mic,'Exchange',40)?.toUpperCase() ?? ''
          instrument={id:record.id+':security:'+Buffer.from(ticker+':'+exchange).toString('hex'),ticker,exchange,
            name:ticker,currency:currency(data.currency ?? defaultCurrency)}
          rowStatements.push(sql(db,`INSERT INTO securities(id,ticker,exchange,name,currency) VALUES (?,?,?,?,?)
            ON CONFLICT(ticker,exchange) DO NOTHING`,instrument.id,instrument.ticker,instrument.exchange,instrument.name,instrument.currency))
          security.push(instrument)
        }
        const quantity = importAmount(data.qty, format, 'Quantity').times(configuration.signageConvention === 'inflows_positive' ? 1 : -1)
        const price = importAmount(data.price, format, 'Price')
        return [...rowStatements,insertEntry(db,id,{accountId:account.id,kind:'trade',date:day,name:data.name ?? instrument.ticker,currency:data.currency ?? defaultCurrency,
          amount:quantity.times(price).toFixed(),security:instrument.id,price:price.toFixed(),quantity:quantity.toFixed(),importId:record.id})]
      }
      let amount = importAmount(data.amount, format)
      if(record.kind==='mint') amount=amount.times(data.entity_type === 'credit' ? 1 : -1)
      if(configuration.amountTypeStrategy === 'custom_column') amount=amount.times(data.entity_type === configuration.amountTypeInflowValue ? -1 : 1)
      else amount=amount.times(configuration.signageConvention === 'inflows_positive' ? -1 : 1)
      const direction = amount.isNegative() ? 'income' : 'expense'
      const selectedCategory=mappedResource(resources,'category',data.category)
      let category = selectedCategory && selectedCategory !== '__new__' ? categories.find((c)=>c.id===selectedCategory) : undefined
      category = category ?? categories.find((c) => c.classification === direction && c.name.toLowerCase() === data.category?.toLowerCase())
      if(!category && data.category && (selectedCategory==='__new__' || !selectedCategory)) {
        const categoryId=record.id+':category:'+Buffer.from(data.category.toLowerCase()+direction).toString('hex')
        category={id:categoryId,name:data.category,classification:direction,color:'#6578af',icon:'tag',parent_id:null}
        rowStatements.push(sql(db,"INSERT INTO categories(id,name,classification,color,icon,created_at,updated_at) VALUES (?,?,?,'#6172f3','shapes',?,?) ON CONFLICT(name,classification) DO NOTHING",categoryId,data.category,direction,new Date().toISOString(),new Date().toISOString()))
        categories.push(category)
      }
      const merchant = merchants.find((m) => m.name.toLowerCase() === data.merchant?.toLowerCase())
      const name=(data.name ?? '').trim() || 'Imported item'
      const tags=(data.tags ?? '').split('|').map((tag)=>tag.trim()).filter(Boolean)
      const tagIds: string[]=[]
      for(const rawTag of tags) {
        const selected=mappedResource(resources,'tags',rawTag)
        const existing=selected && selected !== '__new__' ? availableTagList.find((item)=>item.id===selected) : availableTagList.find((item)=>item.name.toLowerCase()===rawTag.toLowerCase())
        if(existing) tagIds.push(existing.id)
        else if(selected==='__new__' || !selected) {
          const tagId=record.id+':tag:'+Buffer.from(rawTag.toLowerCase()).toString('hex')
          rowStatements.push(sql(db,"INSERT INTO tags(id,name,color,created_at,updated_at) VALUES (?,?,?, ?,?) ON CONFLICT(name) DO NOTHING",tagId,rawTag,'#e99537',new Date().toISOString(),new Date().toISOString()))
          tagIds.push(tagId)
          availableTagList.push({id:tagId,name:rawTag,color:'#e99537'})
        }
      }
      rowStatements.push(insertEntry(db, id, { accountId: account.id, date: day, name,
        amount: amount.toFixed(), currency: currency(data.currency ?? defaultCurrency), notes: optional(data.notes, 'Notes', 4096),
        category: category?.id, merchant: merchant?.id, importId: record.id,categoryLocked:false,merchantLocked:false }))
      for(const tagId of tagIds) rowStatements.push(sql(db,'INSERT OR IGNORE INTO entry_tags(entry_id,tag_id) VALUES (?,?)',id,tagId))
      return rowStatements
    } catch (error) {
      if (error instanceof InputError) throw new InputError(`Row ${item.position}: ${error.message}`)
      throw error
    }
  })
  const cursor = chunk[chunk.length - 1].position
  await db.batch([
    ...statements,
    sql(db, 'UPDATE imports SET processed = ? WHERE id = ?', cursor, record.id),
    continueAt(db, job.id, String(cursor)),
  ])
  return true
}

async function revertStep(env:Bindings, job: Job) {
  const db=env.DB
  const entries = await sql(db, 'DELETE FROM entries WHERE id IN (SELECT id FROM entries WHERE import_id = ? LIMIT 100)', job.ref).run()
  if (entries.meta.changes > 0) {
    await continueAt(db, job.id, '').run()
    return true
  }
  const syncJob=await first(db,'SELECT id FROM rules WHERE active=1 LIMIT 1') ? newRuleSyncJob(db,'revert:'+job.ref) : undefined
  await db.batch([
    sql(db, 'DELETE FROM accounts WHERE import_id = ?', job.ref),
    sql(db, 'DELETE FROM import_rates WHERE import_id = ?', job.ref),
    sql(db, 'DELETE FROM import_prices WHERE import_id = ?', job.ref),
    sql(db, "UPDATE imports SET status='draft',failure_kind=NULL,processed=0,error=NULL WHERE id=?", job.ref),
    complete(db, job.id),
    touchLedger(db),
    ...(syncJob?[syncJob.statement]:[]),
  ])
  if(syncJob) await enqueue(env,syncJob.id)
  return false
}

export async function runRule(env: Bindings, id: string, ignoreAttributeLocks = false) {
  const rule = await first<Rule>(env.DB, 'SELECT * FROM rules WHERE id = ? AND active = 1', id)
  if (!rule) throw new InputError('Rule is inactive or does not exist.', 404)
  const jobId = crypto.randomUUID()
  await sql(env.DB, "INSERT INTO jobs(id,kind,ref,payload) VALUES (?,'rule',?,?)", jobId, id, JSON.stringify({rule,ignoreAttributeLocks})).run()
  await enqueue(env, jobId)
}

async function ruleStep(env: Bindings, job: Job) {
  const db = env.DB
  const payload = JSON.parse(job.payload ?? '{}') as {rule?:Rule;ignoreAttributeLocks?:boolean}
  const rule = payload.rule ?? JSON.parse(job.payload ?? '{}') as Rule
  const ignoreLocks=payload.ignoreAttributeLocks === true
  const batch = await rows<Entry>(db,
    "SELECT e.* FROM ledger e JOIN visible_accounts a ON a.id=e.account_id WHERE e.kind IN ('transaction','transfer') AND a.status IN ('active','draft') AND e.id > ? ORDER BY e.id LIMIT 20", job.cursor)
  if (!batch.length) {
    await complete(db, job.id).run()
    return false
  }
  const selector=JSON.stringify(batch.map((entry)=>entry.id))
  for (const action of actionsFor(rule)) {
    const current=await rows<Entry>(db,`SELECT e.* FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
      WHERE e.id IN (SELECT value FROM json_each(?)) AND e.kind IN ('transaction','transfer') AND a.status IN ('active','draft') ORDER BY e.id`,selector)
    const subset=current.filter((entry)=>matchesRule(entry,rule))
    if(!subset.length) continue
    const actionSelector=JSON.stringify(subset.map((entry)=>entry.id))
    const statements: D1PreparedStatement[] = []
    if (action.kind === 'ai_category' || action.kind === 'ai_merchant') {
      const task = action.kind === 'ai_category' ? 'category' : 'merchant'
      const candidates = task === 'category'
        ? await rows<Category>(db, 'SELECT id,name,classification FROM categories') : await rows<Merchant>(db, 'SELECT id,name FROM merchants')
      const pending = subset.filter((e) => task === 'category' ? !e.category_locked : !e.merchant_locked)
      if (pending.length) {
        const answers = await enrich(env, task, {
          candidates, entries: pending.map((e) => ({ id: e.id,
            name: e.name.replace(/\b\d{7,}\b/g, '[redacted]'), amount: e.amount, currency: e.currency, direction: e.amount.startsWith('-') ? 'income' : 'expense' })),
        })
        for (const answer of answers) {
          if (!answer.value) continue
          if (task === 'category') {
            const target = (candidates as Category[]).find((c) => c.id === answer.value)
            const entry = pending.find((e) => e.id === answer.id)
            if (!target || !entry || target.classification !== (entry.amount.startsWith('-') ? 'income' : 'expense')) continue
            statements.push(sql(db, 'UPDATE entries SET category_id = ? WHERE id=? AND category_locked=0', target.id, answer.id))
          } else {
            const identified = candidates.find((m) => m.id === answer.value || m.name.toLowerCase() === answer.value?.toLowerCase())
            if (identified) {
              statements.push(sql(db, 'UPDATE entries SET merchant_id = ? WHERE id=? AND merchant_locked=0', identified.id, answer.id))
            } else {
              statements.push(sql(db, 'INSERT INTO merchants(id,name) VALUES (?,?) ON CONFLICT(name) DO NOTHING', crypto.randomUUID(), answer.value))
              statements.push(sql(db, 'UPDATE entries SET merchant_id=(SELECT id FROM merchants WHERE name=?) WHERE id=? AND merchant_locked=0', answer.value, answer.id))
            }
          }
        }
      }
    } else {
      const where = ' WHERE id IN (SELECT value FROM json_each(?))'
      if (action.kind === 'category') statements.push(sql(db, "UPDATE entries SET category_id=?" + where + (ignoreLocks?'': ' AND category_locked=0'), action.value, actionSelector))
      if (action.kind === 'merchant') statements.push(sql(db, "UPDATE entries SET merchant_id=?" + where + (ignoreLocks?'': ' AND merchant_locked=0'), action.value, actionSelector))
      if (action.kind === 'rename') statements.push(sql(db, "UPDATE entries SET name=?" + where + (ignoreLocks?'': ' AND name_locked=0'), action.value, actionSelector))
      if (action.kind === 'tag') {
        const unlocked='e.id IN (SELECT value FROM json_each(?)) AND (? OR e.tag_locked=0)'
        statements.push(sql(db, `DELETE FROM entry_tags WHERE entry_id IN (SELECT e.id FROM entries e WHERE ${unlocked})`,actionSelector,Number(ignoreLocks)))
        statements.push(sql(db, `INSERT OR IGNORE INTO entry_tags(entry_id,tag_id) SELECT e.id,? FROM entries e WHERE ${unlocked}`,
          action.value,actionSelector,Number(ignoreLocks)))
      }
    }
    if(statements.length) await db.batch([...statements,touchLedger(db)])
  }
  await continueAt(db, job.id, batch[batch.length - 1].id).run()
  return true
}

function complete(db: D1Database, id: string) {
  return sql(db, "UPDATE jobs SET state='complete',lease=0 WHERE id=?", id)
}

function continueAt(db: D1Database, id: string, cursor: string) {
  return sql(db, "UPDATE jobs SET cursor=?,state='pending',lease=0,attempts=0 WHERE id=?", cursor, id)
}

export async function processJob(env: Bindings, id: string) {
  const db = env.DB
  const job = await sql(db, `UPDATE jobs SET state='running',lease=unixepoch()+120,attempts=attempts+1
    WHERE id=? AND (state='pending' OR (state='running' AND lease <= unixepoch())) RETURNING *`, id).first<Job>()
  if (!job) return
  try {
    let again = false
    if (job.kind === 'import') again = await importStep(env, job)
    if (job.kind === 'revert') again = await revertStep(env, job)
    if (job.kind === 'rule') again = await ruleStep(env, job)
    if (job.kind === 'rebuild') {
      const payload=JSON.parse(job.payload??'{}') as {kind?:string}
      if(payload.kind==='rule_sync') again=await ruleSyncStep(env,job)
      else {
        await env.COMPUTE.getByName('report').report()
        await complete(db, job.id).run()
      }
    }
    if (job.kind === 'account_delete') {
      await destroyAccount(db, job.ref)
      await complete(db, job.id).run()
    }
    if (again) await enqueue(env, job.id)
  } catch (error) {
    const known = error instanceof InputError
    const message = known ? error.message : 'The job did not complete. Check the configuration and try again.'
    if (!known && job.attempts < 4) {
      await sql(db, "UPDATE jobs SET state='pending',lease=0 WHERE id=?", job.id).run()
      throw error
    }
    const patch = [sql(db, "UPDATE jobs SET state='failed',lease=0,error=? WHERE id=?", message, job.id)]
    if (job.kind === 'import' || job.kind === 'revert')
      patch.push(sql(db, "UPDATE imports SET status='failed',failure_kind=?,error=? WHERE id=?", job.kind, message, job.ref))
    if (job.kind === 'account_delete') {
      let previousStatus='active'
      try { previousStatus=String((JSON.parse(job.payload ?? '{}') as {previous_status?:string}).previous_status ?? 'active') } catch {}
      if(!['active','draft','disabled'].includes(previousStatus)) previousStatus='active'
      patch.push(sql(db, "UPDATE accounts SET deletion_status='active',status=?,updated_at=? WHERE id=? AND deletion_status='pending_deletion'", previousStatus,new Date().toISOString(),job.ref))
      patch.push(touchLedger(db))
    }
    await db.batch(patch)
  }
}

export async function queueJobs(batch: MessageBatch<JobMessage>, env: Bindings) {
  for (const message of batch.messages) {
    try {
      if (isFamilyExportMessage(message.body.id)) await processFamilyExport(env, message.body.id)
      else await processJob(env, message.body.id)
      message.ack()
    }
    catch { message.retry({ delaySeconds: 10 }) }
  }
}

export async function scheduleJobs(env: Bindings) {
  const db = env.DB
  const currentDay=await familyToday(db)
  const jobs = await rows<{ id: string }>(db,
    "SELECT id FROM jobs WHERE state='pending' OR (state='running' AND lease <= unixepoch()) ORDER BY created_at LIMIT 20")
  if (jobs.length) await env.JOBS.sendBatch(jobs.map(({ id }) => ({ body: { id } })))
  await scheduleFamilyExports(env)
  await db.batch([
    sql(db, 'DELETE FROM sessions WHERE expires_at <= unixepoch()'),
    sql(db, 'DELETE FROM login_attempts WHERE expires_at <= unixepoch()'),
    sql(db, 'DELETE FROM mfa_challenges WHERE expires_at <= unixepoch()'),
    sql(db, 'DELETE FROM oauth_codes WHERE expires_at <= unixepoch()'),
    sql(db, 'DELETE FROM oauth_tokens WHERE refresh_expires_at IS NOT NULL AND refresh_expires_at <= unixepoch() AND expires_at <= unixepoch()'),
    sql(db, 'DELETE FROM snapshots WHERE id < ?', currentDay),
  ])
}
