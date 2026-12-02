import { familyCurrency, familyTimeZone, familyToday, first, InputError, optional, required, rows, sql, date, touchLedger, today } from '../models/application_record'
import { shiftDate } from '../models/period'
import { accountInput, destroyAccount, getAccount, insertAccount, insertEntry, openingAnchorStatement, type Account, type Category, type Entry, type Security, type Merchant } from '../models/ledger'
import { currency, decimal, Money } from '../../lib/money'
import { isFamilyExportMessage, processFamilyExport, scheduleFamilyExports } from './family_data_export_job'
import { actionsFor, matchesRule, type Rule } from '../models/rule'
import { enrich } from '../models/provider/openai'
import { autoMatchImportedTransfers } from '../models/transfer/matcher'
import { importRowValues, type DraftRow } from '../models/import/row'
import { validateImportInflowValue } from '../models/import/configuration'
import { editableImportStatus, importDependencies, importEditable, importRemovalBlocked, unlinkImportTransfers } from '../models/import/lifecycle'
import { importMappingSteps, importTags, mappedResource, mappingFields, mappingPatch, normalizeMappingChoice, type MappingChoices, type ImportMappingCatalog } from '../models/import/mapping'
import type { Bindings, JobMessage } from '../../config/worker_types'

export { importMapKey } from '../models/import/mapping'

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
  trades: ['date', 'ticker', 'qty', 'price'], accounts: ['name', 'amount'],
} satisfies Record<ImportKind, string[]>

export type ImportRow = {
  id: string; family_id: string; kind: ImportKind; filename: string; headers: string; mapping: string; account_id: string | null
  status: 'draft' | 'processing' | 'complete' | 'reverting' | 'failed'; failure_kind:'import'|'revert'|null
  row_count: number; processed: number; error: string | null; created_at: string; updated_at: string | null
}
type Input = Record<string, unknown>
type Job = { id: string; kind: 'import' | 'revert' | 'rule' | 'rebuild' | 'account_delete'; ref: string; payload: string | null; cursor: string; attempts: number }

export async function getImport(db: D1Database, id: string) {
  const record = await first<ImportRow>(db, 'SELECT * FROM imports WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)', id)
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

export async function importValues(db: D1Database, record: ImportRow): Promise<ImportMappingCatalog> {
  const mapping = JSON.parse(record.mapping) as Record<string,any>
  const format = mapping.__configuration?.numberFormat ?? '1,234.56'
  const defaultCurrency = await familyCurrency(db)
  const options = mappingFields(record)
  const counts = new Map([...options].map((key) => [key,new Map<string,number>()]))
  let cursor=0
  for (;;) {
    const page=await rows<DraftRow>(db,'SELECT position,cells,edits FROM import_rows WHERE import_id=? AND position>? ORDER BY position LIMIT 250',record.id,cursor)
    for(const line of page){
      const values=importRowValues(line,record.kind,mapping,format,defaultCurrency)
      for(const key of options){
        const items = key === 'tags' ? importTags(values[key]) : [(values[key] ?? '').trim()]
        const fieldCounts = counts.get(key)!
        for (const item of items) fieldCounts.set(item,(fieldCounts.get(item) ?? 0) + 1)
      }
    }
    if(page.length<250) break
    cursor=page.at(-1)!.position
  }
  const household = 'family_id=(SELECT family_id FROM family_preferences WHERE id=1)'
  const [accounts,categories,tags] = await Promise.all([
    rows<Account>(db, `SELECT * FROM visible_accounts WHERE ${household} AND status IN ('active','draft') ORDER BY name COLLATE NOCASE`),
    rows<Category>(db, `SELECT * FROM categories WHERE ${household} ORDER BY name COLLATE NOCASE,id`),
    rows<{id:string;name:string;color:string}>(db, `SELECT id,name,color FROM tags WHERE ${household} ORDER BY name COLLATE NOCASE`),
  ])
  return { values:Object.fromEntries([...counts].map(([key,byValue])=>[key,[...byValue.keys()].sort()])),
    counts:Object.fromEntries([...counts].map(([key,byValue])=>[key,Object.fromEntries(byValue)])), accounts,categories,tags }
}

async function importAccountId(db: D1Database, value: unknown) {
  const account = optional(value,'Account',64)
  if (account && !await first(db,'SELECT id FROM visible_accounts WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)',account))
    throw new InputError('Account not found.',404)
  return account
}

export function importUploadComplete(record: ImportRow, mapping = JSON.parse(record.mapping)) {
  const expected = mapping.__upload?.expectedRows
  return record.row_count > 0 && (expected == null || record.row_count === expected)
}

export function importConfigured(record: ImportRow, mapping = JSON.parse(record.mapping)) {
  return importUploadComplete(record,mapping) && !mapping.__templatePending && mandatory[record.kind].every((field)=>typeof mapping[field]==='number')
}

export async function createImport(db: D1Database, owner: string, kind: ImportKind, accountInput?: unknown) {
  const id = crypto.randomUUID()
  const [account,preferences] = await Promise.all([importAccountId(db,accountInput),
    first<{date_format:string}>(db,'SELECT date_format FROM family_preferences WHERE id=1')])
  const dateFormat = kind === 'mint' ? '%m/%d/%Y' : preferences?.date_format ?? '%m-%d-%Y'
  await sql(db, "INSERT INTO imports(id,owner_id,kind,filename,headers,account_id,mapping) VALUES (?,?,?,?,'[]',?,?)",
    id,owner,kind,'import.csv',account,JSON.stringify({__configuration:{dateFormat}})).run()
  return id
}

export async function configureImport(db: D1Database, id: string, data: Input) {
  const record = await getImport(db, id)
  if (!importEditable(record)) throw new InputError('This import cannot be edited while processing or after completion.',409)
  const headers = JSON.parse(record.headers) as string[]
  const mapping = JSON.parse(record.mapping) as Record<string, any>
  if (!importUploadComplete(record,mapping)) throw new InputError('Finish uploading the CSV before configuring the import.',409)
  for (const field of fieldsByKind[record.kind]) {
    const label = data[`import[${field}_col_label]`]
    const value = data['map_' + field] ?? (label === undefined || label === '' ? label : headers.indexOf(String(label)))
    if (value === undefined) continue
    if (value === '') { delete mapping[field]; continue }
    const index = Number(value)
    if (!Number.isInteger(index) || index < 0 || index >= headers.length) throw new InputError('Select a valid CSV column.')
    mapping[field] = index
  }
  for (const field of mandatory[record.kind]) if (!(field in mapping)) throw new InputError('Select a column for ' + field + '.')
  const accountValue = data.account_id ?? data['import[account_id]']
  const account = accountValue === undefined ? record.account_id : await importAccountId(db,accountValue)
  const option = (key: string) => data[key] ?? data[`import[${key}]`]
  const prior=mapping.__configuration??{}
  const configuration={
    dateFormat:option('date_format')??prior.dateFormat??(await first<{date_format:string}>(db,'SELECT date_format FROM family_preferences WHERE id=1'))?.date_format??'%m-%d-%Y',
    numberFormat:option('number_format')??prior.numberFormat??'1,234.56',
    signageConvention:option('signage_convention')??prior.signageConvention??'inflows_positive',
    amountTypeStrategy:record.kind==='transactions'?option('amount_type_strategy')??prior.amountTypeStrategy??'signed_amount':'signed_amount',
    amountTypeInflowValue:option('amount_type_inflow_value')??prior.amountTypeInflowValue??'',
  }
  if(!csvDateFormats.some(([,format])=>format===configuration.dateFormat)) throw new InputError('Select a valid date format.')
  if(!['1,234.56','1.234,56','1 234,56','1,234'].includes(String(configuration.numberFormat))) throw new InputError('Select a valid number format.')
  if(record.kind==='transactions'&&!['signed_amount','custom_column'].includes(String(configuration.amountTypeStrategy)))
    throw new InputError('Select a valid amount type strategy.')
  if (configuration.amountTypeStrategy === 'custom_column') {
    await validateImportInflowValue(db,record,mapping.entity_type,configuration.amountTypeInflowValue)
    configuration.signageConvention = prior.signageConvention || 'inflows_positive'
  } else if (record.kind !== 'accounts' && !['inflows_positive','inflows_negative'].includes(configuration.signageConvention)) {
    throw new InputError('Select a valid amount type.')
  }
  mapping.__configuration=configuration
  delete mapping.__resources
  delete mapping.__templatePending
  const payload = JSON.stringify(mapping)
  const [saved] = await db.batch([
    sql(db, `UPDATE imports SET mapping=?,account_id=? WHERE id=? AND ${editableImportStatus} AND mapping=? AND account_id IS ? AND headers=? RETURNING id`,
      payload,account,id,record.mapping,record.account_id,record.headers),
    sql(db, `UPDATE import_rows SET edits='{}' WHERE import_id=? AND edits<>'{}' AND EXISTS(
      SELECT 1 FROM imports WHERE id=? AND ${editableImportStatus} AND mapping=? AND account_id IS ?)`,id,id,payload,account),
  ])
  if (!saved.results.length) throw new InputError('The import changed while saving the configuration. Try again.',409)
}

const maxCsvRows = 10000

export async function setImportFile(db: D1Database, id: string, input: Input, completeRows?: string[][]) {
  const record = await getImport(db,id)
  if (record.status !== 'draft') throw new InputError('This import is not a draft.',409)
  const headers = csvHeaders(input.headers)
  const previous = JSON.parse(record.mapping)
  const expected = completeRows?.length ?? input.expectedRows
  if (expected !== undefined && (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 1 || expected > maxCsvRows))
    throw new InputError(`CSV must contain between 1 and ${maxCsvRows} rows.`)
  const separator = input.separator ?? previous.__upload?.separator ?? ','
  if (separator !== ',' && separator !== ';') throw new InputError('Select a valid CSV separator.')
  const account = input.accountId === undefined ? record.account_id : await importAccountId(db,input.accountId)
  const uploadId = crypto.randomUUID()
  const mapping = JSON.stringify({__configuration:previous.__configuration, __upload:{ id:uploadId, separator, expectedRows:expected }})
  const statements = [
    sql(db, `UPDATE imports SET filename=?,headers=?,account_id=?,row_count=?,mapping=?
      WHERE id=? AND status='draft' AND mapping=? AND account_id IS ? RETURNING id`,
      required(input.filename,'Filename'),JSON.stringify(headers),account,completeRows?.length ?? 0,mapping,id,record.mapping,record.account_id),
    sql(db, `DELETE FROM import_rows WHERE import_id=? AND EXISTS(SELECT 1 FROM imports WHERE id=? AND mapping=? AND status='draft')`,id,id,mapping),
  ]
  if (completeRows) {
    const encoder = new TextEncoder()
    for (let start=0; start<completeRows.length;) {
      let end = start, bytes = 0
      while (end < completeRows.length) {
        const size = encoder.encode(JSON.stringify(completeRows[end])).byteLength + 40
        if (end > start && bytes + size > 80_000) break
        bytes += size
        end++
      }
      statements.push(insertDraftRows(db,id,draftBatch(start+1,completeRows.slice(start,end),headers.length),mapping))
      start = end
    }
  }
  const [saved] = await db.batch(statements)
  if (!saved.results.length) throw new InputError('The import changed while uploading the CSV. Try again.',409)
  return uploadId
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

function draftBatch(start: number, lines: unknown[], headerCount: number) {
  const batch = lines.map((cells,index) => {
    if (!Array.isArray(cells) || cells.some((value) => typeof value !== 'string'))
      throw new InputError(`Row ${start+index} has invalid data or the wrong number of columns.`)
    return { position:start+index, cells:Array.from({length:headerCount},(_,column)=>cells[column] ?? '') }
  })
  const serialized = JSON.stringify(batch)
  if (new TextEncoder().encode(serialized).byteLength > 350_000) throw new InputError('CSV batch is too large.',413)
  return serialized
}

function insertDraftRows(db: D1Database, id: string, batch: string, mapping: string) {
  return sql(db, `INSERT INTO import_rows(import_id,position,cells)
    SELECT ?,json_extract(value,'$.position'),json_extract(value,'$.cells') FROM json_each(?)
    WHERE EXISTS(SELECT 1 FROM imports WHERE id=? AND status='draft' AND mapping=?)
    ON CONFLICT(import_id,position) DO UPDATE SET cells=excluded.cells`,id,batch,id,mapping)
}

export async function appendDraft(db: D1Database, id: string, input: Input) {
  const record = await getImport(db,id)
  if (record.status !== 'draft') throw new InputError('This import is not a draft.',409)
  const start = Number(input.start)
  if (!Number.isInteger(start) || start < 1 || !Array.isArray(input.rows) || !input.rows.length || input.rows.length > 50)
    throw new InputError('CSV batch is invalid.')
  const upload = JSON.parse(record.mapping).__upload
  if (upload?.expectedRows && input.uploadId !== upload.id) throw new InputError('This CSV upload was replaced. Restart the upload.',409)
  const limit = upload?.expectedRows ?? maxCsvRows
  if (start + input.rows.length - 1 > limit) throw new InputError(`CSV exceeds the maximum row count of ${limit}.`)
  const serialized = draftBatch(start,input.rows,JSON.parse(record.headers).length)
  const [, updated] = await db.batch([
    insertDraftRows(db,id,serialized,record.mapping),
    sql(db,`UPDATE imports SET row_count=(SELECT COUNT(*) FROM import_rows WHERE import_id=?)
      WHERE id=? AND status='draft' AND mapping=? RETURNING id`,id,id,record.mapping),
  ])
  if (!updated.results.length) throw new InputError('The import changed while saving these rows.',409)
}

export async function setDraftRow(db: D1Database, id: string, position: number, data: Input) {
  const record = await getImport(db, id)
  if (!importEditable(record)) throw new InputError('This import cannot be edited while processing or after completion.',409)
  const length = JSON.parse(record.headers).length
  const edits: Record<string,string> = {}
  const raw: Record<string,string> = {}
  for (const [key, value] of Object.entries(data)) {
    const logical = /^import_row\[([a-z_]+)\]$/.exec(key)?.[1]
    const column = /^cell_(\d+)$/.exec(key)?.[1]
    if (logical && fieldsByKind[record.kind].includes(logical)) edits[logical] = requiredEditValue(value)
    if (column && Number(column) < length) raw[Number(column)] = requiredEditValue(value)
  }
  const saved = await sql(db, `UPDATE import_rows SET edits=json_patch(edits,?),
    cells=CASE WHEN ?='{}' THEN cells ELSE (
      SELECT json_group_array(COALESCE(patch.value,cell.value) ORDER BY CAST(cell.key AS INTEGER))
      FROM json_each(import_rows.cells) cell LEFT JOIN json_each(?) patch ON patch.key=CAST(cell.key AS TEXT)
    ) END
    WHERE import_id=? AND position=? AND EXISTS(SELECT 1 FROM imports WHERE id=? AND ${editableImportStatus} AND mapping=? AND account_id IS ?)
    RETURNING position`, JSON.stringify(edits), JSON.stringify(raw), JSON.stringify(raw), id, position, id, record.mapping, record.account_id).first()
  if (saved) return
  if (!await first(db,'SELECT position FROM import_rows WHERE import_id=? AND position=?',id,position)) throw new InputError('Row not found.', 404)
  throw new InputError('The import changed while saving this row. Reload the Clean step and try again.', 409)
}

function requiredEditValue(value: unknown) {
  if (typeof value !== 'string') throw new InputError('Enter a single value for each field.')
  return value
}

async function enqueue(env: Bindings, id: string) {
  try { await env.JOBS.send({ id }) } catch {
    // The pending D1 job remains available for the next scheduled delivery.
    console.warn('Queue unavailable; scheduled dispatch will retry', { job: id })
  }
}

function newRuleSyncJob(db:D1Database,ref:string,guard?:{query:string;args:string[]}) {
  const id=crypto.randomUUID()
  return {id,statement:sql(db,`INSERT INTO jobs(id,kind,ref,payload) SELECT ?,'rebuild',?,'{"kind":"rule_sync"}'
    ${guard ? `WHERE EXISTS(${guard.query})` : ''}`,id,ref,...(guard?.args ?? []))}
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
  if (!['draft', 'failed'].includes(record.status) || !importUploadComplete(record))
    throw new InputError('A draft with data is required to start an import.', 409)
  if (record.row_count > (record.kind==='accounts'?50:10000)) throw new InputError(`This import exceeds the maximum row count of ${record.kind==='accounts'?50:10000}.`)
  const headers = JSON.parse(record.headers) as string[]
  const mapping = JSON.parse(record.mapping) as Record<string,any>
  if (mapping.__templatePending) throw new InputError('Apply the configuration before publishing this import.',409)
  for (const field of fieldsByKind[record.kind]) {
    const value = data['map_' + field]
    if (value === undefined) continue
    if (value === '') { delete mapping[field]; continue }
    const index = Number(value)
    if (!Number.isInteger(index) || index < 0 || index >= headers.length) throw new InputError('Select a valid CSV column.')
    mapping[field] = index
  }
  for (const field of mandatory[record.kind]) if (!(field in mapping)) throw new InputError('Select a column for ' + field + '.')
  const account = data.account_id === undefined ? record.account_id : optional(data.account_id, 'Account', 64)
  if (account && !await first(db, 'SELECT id FROM visible_accounts WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)', account))
    throw new InputError('Account not found.', 404)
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
  if (record.kind === 'transactions' && !['signed_amount','custom_column'].includes(String(configuration.amountTypeStrategy)))
    throw new InputError('Select a valid amount type strategy.')
  if (configuration.amountTypeStrategy === 'custom_column') {
    await validateImportInflowValue(db,record,mapping.entity_type,configuration.amountTypeInflowValue)
    configuration.signageConvention = mapping.__configuration?.signageConvention || 'inflows_positive'
  } else if (record.kind !== 'accounts' && !['inflows_positive','inflows_negative'].includes(configuration.signageConvention)) {
    throw new InputError('Select a valid amount type.')
  }
  mapping.__configuration = configuration
  const draft = {...record,account_id:account,mapping:JSON.stringify(mapping)}
  const validation = await inspectImportRows(db,draft,1,true)
  if (validation.invalidCount) throw new InputError(`Fix ${validation.invalidCount} invalid CSV rows in Clean before confirming.`)
  const values = await importValues(db,draft)
  const choices: MappingChoices = {}
  for (const field of mappingFields(draft)) {
    const prefix = `resource_${field}_`
    choices[field] = { ...mapping.__resources?.[field], ...Object.fromEntries(Object.entries(data)
      .filter(([key,value]) => key.startsWith(prefix) && typeof value === 'string')
      .map(([key,value]) => [key.slice(prefix.length),normalizeMappingChoice(field,String(value))])) }
  }
  const resources: MappingChoices = {}
  for (const step of importMappingSteps(draft,values,choices)) {
    const invalid = step.rows.find((row) => !row.valid)
    if (invalid) throw new InputError(`Select a valid ${step.label.toLowerCase()} for ${invalid.key || 'unassigned rows'}.`)
    resources[step.field] = Object.assign({},...step.rows.map((row) => mappingPatch(step.field,row.key,row.value)[step.field]))
  }
  mapping.__resources = resources
  const jobId = crypto.randomUUID()
  const cleanupAllowed = "SELECT 1 FROM jobs j JOIN imports i ON i.id=j.ref WHERE j.id=? AND i.status='failed'"
  const transfers = record.status === 'failed' ? await unlinkImportTransfers(db,id,cleanupAllowed,jobId) : []
  const cleanup = 'WHERE import_id=? AND EXISTS(SELECT 1 FROM imports WHERE id=? AND status=\'failed\') AND EXISTS(SELECT 1 FROM jobs WHERE id=?)'
  const [queued] = await db.batch([
    sql(db, `INSERT INTO jobs(id,kind,ref,payload) SELECT ?,'import',id,? FROM imports i
      WHERE id=? AND ${editableImportStatus} AND mapping=? AND account_id IS ? AND NOT ${importDependencies} RETURNING id`,
      jobId, JSON.stringify(configuration), id, record.mapping, record.account_id),
    ...transfers,
    sql(db, 'DELETE FROM entries ' + cleanup, id, id, jobId),
    sql(db, 'DELETE FROM accounts ' + cleanup, id, id, jobId),
    sql(db, 'DELETE FROM import_rates ' + cleanup, id, id, jobId),
    sql(db, 'DELETE FROM import_prices ' + cleanup, id, id, jobId),
    sql(db, `UPDATE imports SET mapping=?,account_id=?,status='processing',failure_kind=NULL,processed=0,error=NULL
      WHERE id=? AND EXISTS(SELECT 1 FROM jobs WHERE id=?)`, JSON.stringify(mapping), account, id, jobId),
  ])
  if (!queued.results.length) throw new InputError('The import changed while publishing. Review the mappings and try again.',409)
  await enqueue(env, jobId)
}

export async function revertImport(env: Bindings, id: string) {
  const jobId = crypto.randomUUID()
  const db = env.DB
  const record = await getImport(db, id)
  const retrying=record.status==='failed'&&record.failure_kind==='revert'
  if (record.status !== 'complete'&&!retrying) throw new InputError('Only completed or failed reverts can be reverted.', 409)
  const [queued] = await db.batch([
    sql(db, `INSERT INTO jobs(id,kind,ref) SELECT ?,'revert',i.id FROM imports i WHERE i.id=?
      AND (i.status='complete' OR (i.status='failed' AND i.failure_kind='revert')) AND NOT ${importDependencies} RETURNING id`,jobId,id),
    sql(db, "UPDATE imports SET status='reverting',failure_kind=NULL,error=NULL WHERE id=? AND EXISTS(SELECT 1 FROM jobs WHERE id=?)", id, jobId),
    touchLedger(db),
  ])
  if (!queued.results.length) {
    if (await first(db,`SELECT i.id FROM imports i WHERE i.id=? AND ${importDependencies}`,id)) throw new InputError(importRemovalBlocked,409)
    throw new InputError('The import changed while scheduling its revert.',409)
  }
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

export type ValidatedImportDraftRow = DraftRow & {
  values: Record<string,string>; errors: string[]; fieldErrors: Record<string,string>
}
export type ImportValidationPage = {
  rows: ValidatedImportDraftRow[]; invalidCount: number; totalPages: number; page: number; perPage: number
}

function validateDraftRow(record: ImportRow, row: DraftRow, mapping: Record<string,any>, current: string, defaultCurrency: string): ValidatedImportDraftRow {
  const configuration = mapping.__configuration ?? {}
  const values = importRowValues(row,record.kind,mapping,String(configuration.numberFormat ?? '1,234.56'),defaultCurrency)
  const value = (key: string) => values[key]?.trim() ?? ''
  const fieldErrors: Record<string,string> = {}
  for (const field of mandatory[record.kind]) if (!value(field)) fieldErrors[field] = `${field} is required.`
  if (record.kind !== 'accounts' && value('date')) {
    try { importDate(value('date'),String(configuration.dateFormat??'%m-%d-%Y'),current) }
    catch (error) { fieldErrors.date = error instanceof InputError ? error.message : 'Date is invalid.' }
  }
  for (const [field,label] of record.kind === 'trades' ? [['qty','Quantity'],['price','Price']] : [['amount','Amount']]) {
    if (!value(field)) continue
    try { decimal(value(field),label) }
    catch (error) { fieldErrors[field] = error instanceof InputError ? error.message : `${label} is invalid.` }
  }
  try { currency(value('currency')) }
  catch (error) { fieldErrors.currency = error instanceof InputError ? error.message : 'Currency is invalid.' }
  return { ...row, values, fieldErrors, errors:Object.values(fieldErrors) }
}

export async function inspectImportRow(db: D1Database, record: ImportRow, position: number) {
  const [row, current, defaultCurrency] = await Promise.all([
    first<DraftRow>(db,'SELECT position,cells,edits FROM import_rows WHERE import_id=? AND position=?',record.id,position),
    familyToday(db),familyCurrency(db),
  ])
  if (!row) throw new InputError('Row not found.',404)
  return validateDraftRow(record,row,JSON.parse(record.mapping),current,defaultCurrency)
}

export async function inspectImportRows(db: D1Database, record: ImportRow, page=1, errorsOnly=false, perPage=10): Promise<ImportValidationPage> {
  const [current,defaultCurrency] = await Promise.all([familyToday(db),familyCurrency(db)])
  const mapping = JSON.parse(record.mapping) as Record<string,any>
  const offset = (page - 1) * perPage
  const visible: ValidatedImportDraftRow[] = []
  let lastPage: ValidatedImportDraftRow[] = []
  let invalidCount = 0, count = 0, cursor = 0
  for (;;) {
    const batch = await rows<DraftRow>(db,'SELECT position,cells,edits FROM import_rows WHERE import_id=? AND position>? ORDER BY position LIMIT 250',record.id,cursor)
    for (const row of batch) {
      const validation = validateDraftRow(record,row,mapping,current,defaultCurrency)
      const invalid = validation.errors.length > 0
      if (invalid) invalidCount++
      if (errorsOnly && !invalid) continue
      if (count >= offset && count < offset + perPage) visible.push(validation)
      if (count % perPage === 0) lastPage = []
      lastPage.push(validation)
      count++
    }
    if (batch.length < 250) break
    cursor = batch.at(-1)!.position
  }
  const totalPages = Math.max(1, Math.ceil(count / perPage))
  return { rows:page > totalPages ? lastPage : visible, invalidCount, totalPages, page:Math.min(page,totalPages), perPage }
}

async function importStep(env: Bindings, job: Job) {
  const db = env.DB
  const record = await getImport(db, job.ref)
  const timeZone=await familyTimeZone(db)
  const todayDate=today(timeZone)
  const chunk = await rows<DraftRow>(db,
    'SELECT position,cells,edits FROM import_rows WHERE import_id = ? AND position > ? ORDER BY position LIMIT 15', job.ref, Number(job.cursor || 0))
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
  const configuration = job.payload ? JSON.parse(job.payload) : {}
  const resources = configuration.resources ?? mapping.__resources ?? {}
  const format = configuration.numberFormat ?? mapping.__configuration?.numberFormat ?? '1,234.56'
  const dateFormat = configuration.dateFormat ?? mapping.__configuration?.dateFormat ?? '%m-%d-%Y'
  const household = 'family_id=(SELECT family_id FROM family_preferences WHERE id=1)'
  const [accounts, security, categories, merchants, availableTagList, defaultCurrency] = await Promise.all([
    rows<Account>(db,`SELECT * FROM visible_accounts WHERE ${household} AND status IN ('active','draft')`), rows<Security>(db,'SELECT * FROM securities'),
    rows<Category>(db,`SELECT * FROM categories WHERE ${household}`), rows<Merchant>(db,`SELECT * FROM merchants WHERE ${household}`),
    rows<{id:string;name:string;color:string}>(db,`SELECT id,name,color FROM tags WHERE ${household}`), familyCurrency(db),
  ])
  const statements = chunk.flatMap((item) => {
    try {
      const data = importRowValues(item,record.kind,mapping,format,defaultCurrency)
      const id = record.id + ':' + item.position
      if (record.kind === 'accounts') {
        const selected = mappedResource(resources,'entity_type',data.entity_type) ?? ''
        const type = normalizeMappingChoice('entity_type',selected)
        if (!['depository','investment','property','vehicle','crypto','other_asset','credit_card','loan','other_liability'].includes(type))
          throw new InputError('Select an accountable type for ' + (data.entity_type ?? 'this row') + '.')
        const amount = decimal(data.amount,'Balance')
        const account = accountInput({ name:required(data.name,'Account name'),type,currency:data.currency ?? defaultCurrency,
          opening_balance:amount.toFixed(),opening_date:shiftDate(todayDate,-365*2) },undefined,timeZone)
        return [insertAccount(db,id,account,record.id),openingAnchorStatement(db,id,account,record.id)]
      }
      const candidates = security.filter((s) => s.ticker.toUpperCase() === data.ticker?.toUpperCase() &&
        (!(data.exchange_operating_mic ?? '') || (data.exchange_operating_mic ?? '').toUpperCase() === s.exchange))
      let instrument = candidates.length === 1 ? candidates[0] : undefined
      const rowStatements: D1PreparedStatement[] = []
      let account = record.account_id ? accounts.find((a) => a.id === record.account_id) : undefined
      const accountName = data.account?.trim() ?? ''
      if (!account && !record.account_id) {
        const selected = mappedResource(resources,'account',accountName)
        if (selected && selected !== '__new__') account = accounts.find((candidate) => candidate.id === selected)
        if (accountName && (selected === '__new__' || selected === undefined)) {
          account = accounts.find((candidate) => candidate.name.toLowerCase() === accountName.toLowerCase())
        }
        if (!account && accountName && (selected === '__new__' || selected === undefined)) {
          const id = record.id + ':account:' + Buffer.from(accountName).toString('hex')
          const accountData=accountInput({ name:accountName,type:'depository',currency:defaultCurrency,opening_balance:'0',opening_date:shiftDate(todayDate,-365*2) },undefined,timeZone)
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
        const quantity = decimal(data.qty, 'Quantity').times(configuration.signageConvention === 'inflows_positive' ? 1 : -1)
        const price = decimal(data.price, 'Price')
        return [...rowStatements,insertEntry(db,id,{accountId:account.id,kind:'trade',date:day,name:data.name ?? instrument.ticker,currency:data.currency ?? defaultCurrency,
          amount:quantity.times(price).toFixed(),security:instrument.id,price:price.toFixed(),quantity:quantity.toFixed(),importId:record.id})]
      }
      let amount = decimal(data.amount)
      if(configuration.amountTypeStrategy === 'custom_column') amount=amount.times(data.entity_type === configuration.amountTypeInflowValue ? -1 : 1)
      else amount=amount.times(configuration.signageConvention === 'inflows_positive' ? -1 : 1)
      const direction = amount.isNegative() ? 'income' : 'expense'
      const categoryName = data.category?.trim() ?? ''
      const selectedCategory=mappedResource(resources,'category',categoryName)
      let category = selectedCategory && selectedCategory !== '__new__' ? categories.find((c)=>c.id===selectedCategory) : undefined
      const createCategory = selectedCategory === '__new__' || selectedCategory === undefined
      if (!category && categoryName && createCategory) category = categories.find((c) => c.name.toLowerCase() === categoryName.toLowerCase())
      if(!category && categoryName && createCategory) {
        const categoryId=record.id+':category:'+Buffer.from(categoryName.toLowerCase()+direction).toString('hex')
        category={id:categoryId,name:categoryName,classification:direction,color:'#6578af',icon:'tag',parent_id:null}
        rowStatements.push(sql(db,"INSERT INTO categories(id,name,classification,color,icon,created_at,updated_at) VALUES (?,?,?,'#6172f3','shapes',?,?) ON CONFLICT(name,classification) DO NOTHING",categoryId,categoryName,direction,new Date().toISOString(),new Date().toISOString()))
        categories.push(category)
      }
      const merchant = merchants.find((m) => m.name.toLowerCase() === data.merchant?.toLowerCase())
      const name=(data.name ?? '').trim() || 'Imported item'
      const tags=importTags(data.tags)
      const tagIds: string[]=[]
      for(const rawTag of tags) {
        const selected=mappedResource(resources,'tags',rawTag)
        const createTag = selected === '__new__' || selected === undefined
        const existing=selected && selected !== '__new__' ? availableTagList.find((item)=>item.id===selected) :
          createTag && rawTag ? availableTagList.find((item)=>item.name.toLowerCase()===rawTag.toLowerCase()) : undefined
        if(existing) tagIds.push(existing.id)
        else if(rawTag && createTag) {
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
  const db = env.DB
  const record = await getImport(db,job.ref)
  if (record.status !== 'reverting') {
    await complete(db,job.id).run()
    return false
  }
  const id = record.id
  const allowed = `SELECT i.id FROM imports i WHERE i.id=? AND i.status='reverting' AND NOT ${importDependencies}`
  const transfers = await unlinkImportTransfers(db,id,allowed,id)
  const syncJob = await first(db,'SELECT id FROM rules WHERE active=1 LIMIT 1')
    ? newRuleSyncJob(db,'revert:'+id,{query:allowed,args:[id]}) : undefined
  const cleanup = [...transfers, ...['entries','accounts','import_rates','import_prices'].map((table)=>
    sql(db,`DELETE FROM ${table} WHERE import_id IN (${allowed})`,id)), ...(syncJob ? [syncJob.statement] : [])]
  const result = await db.batch([...cleanup,
    sql(db,`UPDATE imports SET status='draft',failure_kind=NULL,processed=0,error=NULL WHERE id IN (${allowed}) RETURNING id`,id),
    complete(db,job.id),touchLedger(db),
  ])
  if (!result[cleanup.length].results.length) throw new InputError(importRemovalBlocked,409)
  if (syncJob) await enqueue(env,syncJob.id)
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
    if (job.kind === 'import' || job.kind === 'revert') {
      patch.push(sql(db, "UPDATE imports SET status='failed',failure_kind=?,error=? WHERE id=? AND status=?",
        job.kind,message,job.ref,job.kind==='import' ? 'processing' : 'reverting'))
      patch.push(touchLedger(db))
    }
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
