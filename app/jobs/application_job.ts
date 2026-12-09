import type { CreationReceipt } from '../models/ledger'
import { familyCurrency, familyTimeZone, familyToday, first, InputError, optional, required, rows, sql, date, entryDate, touchLedger, today } from '../models/application_record'
import { dateFormats, shiftDate } from '../models/period'
import { accountIdLength, accountInput, destroyAccount, getAccount, insertAccount, insertEntry, openingAnchorStatement, type Account, type Category, type Entry, type Security, type Merchant } from '../models/ledger'
import { currency, decimal, Money } from '../../lib/money'
import { isFamilyExportMessage, processFamilyExport, scheduleFamilyExports } from './family_data_export_job'
import { familyRules, findRule } from '../models/rule'
import { ruleStep } from './rule_job'
import { autoCategorizeJob } from './auto_categorize_job'
import { autoDetectMerchantsJob } from './auto_detect_merchants_job'
import { completeLeasedJob, invalidateHouseholdCache } from './data_cache_clear_job'
import { resetHousehold } from './family_reset_job'
import { purgeUser, userPurgePayload } from './user_purge_job'
import { expireSyncs, waitingForSyncChildren, type SyncScope } from '../models/sync'
import { createAccountSyncs, insertSync, ownsSync, performSync, readySyncParent, waitForAccountSyncs, type JobGuard, type SyncJob } from './sync_job'
import { dispatchJob } from './dispatch'
import { importJobBatch, lostImportClaim } from './import_job_claim'
import { importDecimal, importRowValues, validImportNumberFormat, type DraftRow } from '../models/import/row'
import type { CsvCell } from '../models/import/csv'
import { importableAccounts, importedAccountIds } from '../models/import/account_mapping'
import { publishImportLabels, stageImportLabels, type ImportTag } from '../models/import/publish_labels'
import { validateImportInflowValue } from '../models/import/configuration'
import { accountImportInProgress, editableImportStatus, importDependencies, importEditable, importRemovalBlocked } from '../models/import/lifecycle'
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
type Job = {
  id:string; kind:'import'|'revert'|'rule'|'rebuild'|'account_delete'|'auto_categorize'|'auto_detect_merchants'
  ref:string; payload:string|null; cursor:string; attempts:number; lease:number
  sync_scope:SyncScope|null; sync_family_id:string|null; sync_parent_id:string|null
}

export async function getImport(db: D1Database, id: string) {
  const record = await first<ImportRow>(db, 'SELECT * FROM imports WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)', id)
  if (!record) throw new InputError('Import not found.', 404)
  return record
}

export const csvDateFormats = dateFormats

export const templateForKind: Record<ImportKind,string> = {
  transactions: 'date*,amount*,name,currency,category,tags,account,notes\r\n05/15/2024,-45.99,Grocery Store,USD,Food,groceries|essentials,Checking Account,Monthly grocery run\r\n05/16/2024,1500.00,Salary,,Income,,Main Account,\r\n05/17/2024,-12.50,Coffee Shop,,,coffee,,\r\n',
  trades: 'date*,ticker*,exchange_operating_mic,currency,qty*,price*,account,name\r\n05/15/2024,AAPL,XNAS,USD,10,150.00,Trading Account,Apple Inc. Purchase\r\n05/16/2024,GOOGL,XNAS,USD,-5,2500.00,Investment Account,Alphabet Inc. Sale\r\n05/17/2024,TSLA,XNAS,USD,2,700.50,Retirement Account,Tesla Inc. Purchase\r\n',
  accounts: 'Account type*,Name*,Balance*,Currency\r\nChecking,Main Checking Account,1000.00,VND\r\nSavings,Emergency Fund,5000.00,VND\r\nCredit Card,Rewards Card,-500.00,VND\r\n',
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
    importableAccounts(db,record.family_id),
    rows<Category>(db, `SELECT * FROM categories WHERE ${household} ORDER BY name COLLATE NOCASE,id`),
    rows<{id:string;name:string;color:string}>(db, `SELECT id,name,color FROM tags WHERE ${household} ORDER BY name COLLATE NOCASE`),
  ])
  return { values:Object.fromEntries([...counts].map(([key,byValue])=>[key,[...byValue.keys()].sort()])),
    counts:Object.fromEntries([...counts].map(([key,byValue])=>[key,Object.fromEntries(byValue)])), accounts,categories,tags }
}

async function importAccountId(db: D1Database, value: unknown) {
  const account = optional(value,'Account',accountIdLength)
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
  const created = await sql(db, `INSERT INTO imports(id,owner_id,kind,filename,headers,account_id,mapping,family_id)
    SELECT ?,u.id,?,?,'[]',?,?,u.family_id FROM users u JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    WHERE u.id=? AND u.active=1`,id,kind,'import.csv',account,JSON.stringify({__configuration:{dateFormat}}),owner).run()
  if (!created.meta.changes) throw new InputError('This account is no longer active.',403)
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
  if(!validImportNumberFormat(configuration.numberFormat)) throw new InputError('Select a valid number format.')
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

export async function setImportFile(db: D1Database, id: string, input: Input, completeRows?: CsvCell[][]) {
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
  const preserveEmptyCells = completeRows!==undefined || input.preserveEmptyCells===true
  const mapping = JSON.stringify({__configuration:previous.__configuration,
    __upload:{ id:uploadId, separator, expectedRows:expected, preserveEmptyCells }})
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
      statements.push(insertDraftRows(db,id,draftBatch(start+1,completeRows.slice(start,end),headers.length,preserveEmptyCells),mapping))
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
  const created = await sql(db, `INSERT INTO imports(id,owner_id,kind,filename,headers,family_id)
    SELECT ?,u.id,?,?,?,u.family_id FROM users u JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    WHERE u.id=? AND u.active=1`,id,kind,required(input.filename,'Filename'),JSON.stringify(headers),owner).run()
  if (!created.meta.changes) throw new InputError('This account is no longer active.',403)
  return id
}

function csvHeaders(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.some((header) => typeof header !== 'string'))
    throw new InputError('CSV must have headers and at least one row of data.')
  // Rails accepts blank and repeated labels. The importer addresses fields by
  // their selected column, so retaining the original labels is safe here.
  return value as string[]
}

function draftBatch(start: number, lines: unknown[], headerCount: number,preserveEmptyCells:boolean) {
  const batch = lines.map((cells,index) => {
    if (!Array.isArray(cells) || cells.some((value) => typeof value !== 'string' && !(preserveEmptyCells && value===null)))
      throw new InputError(`Row ${start+index} has invalid data or the wrong number of columns.`)
    return { position:start+index, cells:Array.from({length:headerCount},(_,column)=>cells[column] ?? (preserveEmptyCells?null:'')) }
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
  const serialized = draftBatch(start,input.rows,JSON.parse(record.headers).length,upload?.preserveEmptyCells===true)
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

export async function enqueue(env: Bindings, id: string) {
  await dispatchJob(env.JOBS,id)
}

export async function enqueueSync(env:Bindings,accountId?:string) {
  const id = crypto.randomUUID()
  const [,queued] = await env.DB.batch([expireSyncs(env.DB),insertSync(env.DB,id,accountId)])
  if (queued.meta.changes) await enqueue(env,id)
}

export async function enqueueHouseholdMaintenance(env:Bindings,kind:'data_cache_clear'|'family_reset') {
  const id = crypto.randomUUID()
  const payload = JSON.stringify({kind})
  const queued = await sql(env.DB,`INSERT INTO jobs(id,kind,ref,payload)
    SELECT ?,'rebuild',f.family_id,? FROM family_preferences f WHERE f.id=1 AND NOT EXISTS (
      SELECT 1 FROM jobs WHERE ref=f.family_id AND kind='rebuild' AND payload=? AND state IN ('pending','running')
    )`,id,payload,payload).run()
  if (queued.meta.changes) await enqueue(env,id)
}

function newRuleSyncJob(db:D1Database,ref:string,guard?:JobGuard) {
  const id=crypto.randomUUID()
  return {id,statement:sql(db,`INSERT INTO jobs(id,kind,ref,payload) SELECT ?,'rebuild',?,'{"kind":"rule_sync"}'
    ${guard ? `WHERE EXISTS(${guard.query})` : ''}`,id,ref,...(guard?.args ?? []))}
}

function newRuleJob(db:D1Database,ruleId:string,guard?:JobGuard) {
  const id = crypto.randomUUID()
  return {id,statement:sql(db,`INSERT INTO jobs(id,kind,ref) SELECT ?,'rule',?
    ${guard ? `WHERE EXISTS(${guard.query})` : ''}`,id,ruleId,...(guard?.args??[]))}
}

async function ruleSyncStep(env:Bindings,job:Job) {
  const db=env.DB
  const lease = "id=? AND state='running' AND lease=?"
  const guard:JobGuard = {query:'SELECT 1 FROM jobs WHERE '+lease,args:[job.id,job.lease]}
  if (job.ref.startsWith('refresh:') && !await first(db,'SELECT id FROM family_preferences WHERE id=1 AND family_id=?',job.ref.slice(8))) {
    await completeLeasedJob(db,job).run()
    return false
  }
  const rules=await rows<{id:string}>(db,`SELECT id FROM rules WHERE active=1 AND ${familyRules} AND id>? ORDER BY id LIMIT 20`,job.cursor)
  if(!rules.length) {
    await completeLeasedJob(db,job).run()
    return false
  }
  const ruleJobs=rules.map((rule)=>newRuleJob(db,rule.id,guard))
  const progress=sql(db,`UPDATE jobs SET cursor=?,state='pending',lease=0,attempts=0 WHERE ${lease}`,rules.at(-1)!.id,...guard.args)
  const result=await db.batch([...ruleJobs.map(({statement})=>statement),progress])
  if (!result.at(-1)?.meta.changes) return false
  for(const {id} of ruleJobs) await enqueue(env,id)
  return true
}

export async function scheduleAccountDeletion(env: Bindings, accountId: string,receipt?:CreationReceipt) {
  const db = env.DB
  const account = await getAccount(db, accountId)
  const jobId = crypto.randomUUID()
  const [marked,queued] = await db.batch([
    sql(db,`UPDATE accounts AS a SET deletion_status='pending_deletion',status='pending_deletion',updated_at=?
      WHERE a.id=? AND a.deletion_status='active' AND NOT ${accountImportInProgress} RETURNING id`,new Date().toISOString(),account.id),
    sql(db, `INSERT INTO jobs(id,kind,ref,payload)
      SELECT ?,'account_delete',id,? FROM accounts WHERE id=? AND changes()=1 RETURNING id`,jobId,
      JSON.stringify({previous_status:account.status}),account.id),
    sql(db,'UPDATE ledger_revision SET revision=revision+1 WHERE id=1 AND changes()=1'),
    ...(receipt?[receipt(jobId,{query:"SELECT 1 FROM jobs WHERE id=?",values:[jobId]})]:[]),
  ])
  if (!marked.results.length || !queued.results.length) {
    if (await first(db,`SELECT a.id FROM accounts a WHERE a.id=? AND ${accountImportInProgress}`,account.id))
      throw new InputError('This account has an import in progress.',409)
    throw new InputError('Account deletion is already scheduled.', 409)
  }
  await enqueue(env, jobId)
  return jobId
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
  const account = data.account_id===undefined?record.account_id:optional(data.account_id,'Account',accountIdLength)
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
  if (!validImportNumberFormat(configuration.numberFormat))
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
  const accountTargets = [account,...Object.values(resources.account??{})].filter((target)=>target && target!=='__new__')
  const cleanup = 'WHERE import_id=? AND EXISTS(SELECT 1 FROM imports WHERE id=? AND status=\'failed\') AND EXISTS(SELECT 1 FROM jobs WHERE id=?)'
  const [queued] = await db.batch([
    sql(db, `INSERT INTO jobs(id,kind,ref,payload) SELECT ?,'import',id,? FROM imports i
      WHERE id=? AND ${editableImportStatus} AND mapping=? AND account_id IS ? AND NOT ${importDependencies}
      AND NOT EXISTS(SELECT 1 FROM json_each(?) target WHERE NOT EXISTS(
        SELECT 1 FROM visible_accounts a WHERE a.id=target.value AND a.family_id=i.family_id AND a.status<>'pending_deletion'
      )) RETURNING id`,jobId,JSON.stringify({...configuration,exactAccountMapping:true,exactLabelMapping:true,preserveEditedNames:true}),id,record.mapping,record.account_id,
      JSON.stringify(accountTargets)),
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

function minimumImportDate(current:string) {
  const cutoffYear=String(Number(current.slice(0,4))-30)
  const monthDay=current.slice(4)==='-02-29'?'-02-28':current.slice(4)
  return cutoffYear+monthDay
}

function importDateRangeError(current:string) {
  return new InputError(`Date must be between ${minimumImportDate(current)} and ${current}.`)
}

function validateImportDate(parsed:string,current=today()) {
  const minimum=minimumImportDate(current)
  if(parsed<minimum||parsed>current) throw new InputError(`Date must be between ${minimum} and ${current}.`)
  return parsed
}

function importDateFormatError(format:string) {
  return new InputError(`Date must exactly match the format: ${format}.`)
}

export function importDate(raw: unknown, format='%m/%d/%Y',current=today()) {
  if (typeof raw !== 'string') return validateImportDate(date(raw),current)
  const trimmed = raw.trim()
  const keys:string[]=[]
  const tokens:Record<string,{key:string;pattern:string}>={
    '%Y':{key:'year',pattern:'([+-]?\\d+)'},'%m':{key:'month',pattern:'(\\d{1,2})'},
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
  // Rails Date.strptime consumes the configured date at the start of the cell.
  const match = new RegExp(pattern).exec(trimmed)
  if(!match) throw importDateFormatError(format)
  const values: Record<string,string> = {}
  for(const [index,key] of keys.entries()) values[key]=match[index+1].trim()
  const month=Number(values.month),day=Number(values.day)
  const yearDigits=values.year.replace(/^[+-]/,'')
  const lastFourYearDigits=Number(yearDigits.slice(-4))
  const leapYear=lastFourYearDigits%4===0&&(lastFourYearDigits%100!==0||lastFourYearDigits%400===0)
  const daysInMonth=[31,leapYear?29:28,31,30,31,30,31,31,30,31,30,31][month-1]
  if(!Number.isInteger(month)||!Number.isInteger(day)||month<1||month>12||day<1||day>daysInMonth)
    throw importDateFormatError(format)
  const magnitude=Number(yearDigits)
  const year=values.year.startsWith('-')?-magnitude:magnitude
  if(!Number.isSafeInteger(year)||year<0||year>9999) throw importDateRangeError(current)
  let parsed:string
  try { parsed=date(`${String(year).padStart(4,'0')}-${values.month.padStart(2,'0')}-${values.day.trim().padStart(2,'0')}`) }
  catch { throw importDateFormatError(format) }
  return validateImportDate(parsed,current)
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
    try { importDecimal(value(field),label) }
    catch (error) { fieldErrors[field] = error instanceof InputError ? error.message : `${label} is invalid.` }
  }
  try {
    if (!value('currency')) throw new InputError("Currency can't be blank.")
    currency(value('currency'))
  }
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

async function importForJob(db:D1Database,job:Job,status:'processing'|'reverting') {
  const record = await first<ImportRow>(db,`SELECT * FROM imports WHERE id=? AND status=?
    AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`,job.ref,status)
  if (!record) await sql(db,`UPDATE jobs SET state='complete',lease=0
    WHERE id=? AND state='running' AND lease=? AND cursor=? AND attempts=?`,job.id,job.lease,job.cursor,job.attempts).run()
  return record
}

async function importStep(env: Bindings, job: Job) {
  const db = env.DB
  const record = await importForJob(db,job,'processing')
  if (!record) return false
  const configuration = job.payload ? JSON.parse(job.payload) : {}
  const exactLabelMapping = configuration.exactLabelMapping===true
  const timeZone=await familyTimeZone(db)
  const todayDate=today(timeZone)
  const chunk = await rows<DraftRow>(db,
    'SELECT position,cells,edits FROM import_rows WHERE import_id = ? AND position > ? ORDER BY position LIMIT 15', job.ref, Number(job.cursor || 0))
  if (!chunk.length) {
    const syncId = crypto.randomUUID()
    const [,sync] = await importJobBatch(db,job,[
      expireSyncs(db),
      insertSync(db,syncId,undefined,{query:"SELECT 1 FROM imports WHERE id=? AND status='processing'",args:[record.id]}),
      ...publishImportLabels(db,record.id,record.family_id,exactLabelMapping),
      sql(db, "UPDATE imports SET status='complete' WHERE id=?", record.id), complete(db, job.id), touchLedger(db),
    ])
    if (sync.meta.changes) await enqueue(env,syncId)
    return false
  }
  const mapping = JSON.parse(record.mapping) as Record<string, any>
  const resources = configuration.resources ?? mapping.__resources ?? {}
  const format = configuration.numberFormat ?? mapping.__configuration?.numberFormat ?? '1,234.56'
  const dateFormat = configuration.dateFormat ?? mapping.__configuration?.dateFormat ?? '%m-%d-%Y'
  const household = 'family_id=(SELECT family_id FROM family_preferences WHERE id=1)'
  const [accounts, security, categories, merchants, availableTagList, defaultCurrency] = await Promise.all([
    rows<Account>(db,`SELECT * FROM visible_accounts WHERE ${household} AND status<>'pending_deletion'
      UNION SELECT * FROM accounts WHERE ${household} AND import_id=? AND status<>'pending_deletion'`,record.id), rows<Security>(db,'SELECT * FROM securities'),
    rows<Category>(db,`SELECT * FROM categories WHERE ${household}`), rows<Merchant>(db,`SELECT * FROM merchants WHERE ${household}`),
    rows<{id:string;name:string;color:string}>(db,`SELECT id,name,color FROM tags WHERE ${household}`), familyCurrency(db),
  ])
  const prepared = chunk.map((item)=>({item,data:importRowValues(item,record.kind,mapping,format,defaultCurrency)}))
  const sameLabelName = (left:string,right:string)=>exactLabelMapping?left===right:left.toLowerCase()===right.toLowerCase()
  const exactAccountMapping = configuration.exactAccountMapping===true
  const accountIds = exactAccountMapping && !record.account_id && record.kind!=='accounts'
    ? await importedAccountIds(record.id,prepared.flatMap(({data})=>{
      const name = data.account?.trim()
      const choice = name?mappedResource(resources,'account',name):undefined
      return name && (choice==='__new__'||choice===undefined)?[name]:[]
    })) : new Map<string,string>()
  const statements = prepared.flatMap(({item,data})=>{
    try {
      const id = record.id + ':' + item.position
      if (record.kind === 'accounts') {
        const selected = mappedResource(resources,'entity_type',data.entity_type) ?? ''
        const type = normalizeMappingChoice('entity_type',selected)
        if (!['depository','investment','property','vehicle','crypto','other_asset','credit_card','loan','other_liability'].includes(type))
          throw new InputError('Select an accountable type for ' + (data.entity_type ?? 'this row') + '.')
        const amount = importDecimal(data.amount,'Balance')
        const account = accountInput({ name:data.name,type,currency:data.currency ?? defaultCurrency,
          opening_balance:amount.toFixed() },undefined,timeZone)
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
          const id = accountIds.get(accountName)??record.id+':account:'+Buffer.from(accountName).toString('hex')
          // In-progress jobs from the older worker keep the same destination for every batch.
          account = exactAccountMapping
            ? accounts.find((candidate)=>candidate.id===id || (selected===undefined && candidate.name===accountName))
            : accounts.find((candidate)=>candidate.name.toLowerCase()===accountName.toLowerCase())
          if (!account) {
            const accountData=accountInput({name:accountName,type:'depository',currency:defaultCurrency,opening_balance:'0',opening_date:todayDate},undefined,timeZone)
            rowStatements.push(insertAccount(db,id,accountData,record.id))
            account = {...accountData,id,opening_balance:accountData.openingBalance,opening_date:accountData.openingDate} as unknown as Account
            accounts.push(account)
          }
        }
      }
      if (!account) throw new InputError('Select or create an account for this row.')
      const day = importDate(data.date,dateFormat,todayDate)
      if (record.kind==='mint') entryDate(day,timeZone)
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
        const quantity = importDecimal(data.qty,'Quantity',48)
        const price = importDecimal(data.price,'Price',48)
        const signed = configuration.signageConvention==='inflows_positive'?quantity:quantity.negated()
        const amount = decimal(signed.times(price).toFixed(),'Amount')
        return [...rowStatements,insertEntry(db,id,{accountId:account.id,kind:'trade',date:day,name:data.name ?? instrument.ticker,currency:data.currency ?? defaultCurrency,
          amount:amount.toFixed(),security:instrument.id,price:price.toDecimalPlaces(4).toFixed(),
          quantity:quantity.toDecimalPlaces(4).toFixed(),importId:record.id})]
      }
      let amount = importDecimal(data.amount)
      if(configuration.amountTypeStrategy === 'custom_column') amount=amount.times(data.entity_type === configuration.amountTypeInflowValue ? -1 : 1)
      else amount=amount.times(configuration.signageConvention === 'inflows_positive' ? -1 : 1)
      const categoryName = data.category?.trim() ?? ''
      const selectedCategory=mappedResource(resources,'category',categoryName)
      let category = selectedCategory && selectedCategory !== '__new__' ? categories.find((c)=>c.id===selectedCategory) : undefined
      const createCategory = selectedCategory === '__new__' || selectedCategory === undefined
      if (!category && categoryName && createCategory) category = categories.find(({name})=>sameLabelName(name,categoryName))
      const newCategory = !category && categoryName && createCategory?categoryName:null
      const merchant = merchants.find((m) => m.name.toLowerCase() === data.merchant?.toLowerCase())
      const name = configuration.preserveEditedNames ? (data.name??'Imported item') : (data.name??'').trim()||'Imported item'
      if (record.kind==='mint' && !name.trim()) throw new InputError("Name can't be blank.")
      const tags=importTags(data.tags)
      const tagReferences:ImportTag[] = []
      for(const rawTag of tags) {
        const selected=mappedResource(resources,'tags',rawTag)
        const createTag = selected === '__new__' || selected === undefined
        const existing=selected && selected !== '__new__' ? availableTagList.find((item)=>item.id===selected) :
          createTag && rawTag ? availableTagList.find(({name})=>sameLabelName(name,rawTag)) : undefined
        if(existing) tagReferences.push({id:existing.id})
        else if(rawTag && createTag) tagReferences.push({name:rawTag})
      }
      rowStatements.push(insertEntry(db, id, { accountId: account.id, date: day, name,
        amount: amount.toFixed(), currency: currency(data.currency ?? defaultCurrency), notes: data.notes??'',
        category: category?.id, merchant: merchant?.id, importId: record.id,categoryLocked:false,merchantLocked:false }))
      if (newCategory || tagReferences.length) rowStatements.push(stageImportLabels(db,id,newCategory,tagReferences))
      return rowStatements
    } catch (error) {
      if (error instanceof InputError) throw new InputError(`Row ${item.position}: ${error.message}`)
      throw error
    }
  })
  const cursor = chunk[chunk.length - 1].position
  await importJobBatch(db,job,[
    ...statements,
    sql(db, 'UPDATE imports SET processed = ? WHERE id = ?', cursor, record.id),
    sql(db,"UPDATE jobs SET cursor=?,state='pending',lease=0,attempts=0 WHERE id=?",String(cursor),job.id),
  ])
  return true
}

async function revertStep(env:Bindings, job: Job) {
  const db = env.DB
  const record = await importForJob(db,job,'reverting')
  if (!record) return false
  const id = record.id
  const allowed = `SELECT i.id FROM imports i WHERE i.id=? AND i.status='reverting' AND NOT ${importDependencies}`
  const syncId = crypto.randomUUID()
  const cleanup = [...['entries','accounts','import_rates','import_prices'].map((table)=>
    sql(db,`DELETE FROM ${table} WHERE import_id IN (${allowed})`,id)),expireSyncs(db)]
  const reverted = "EXISTS(SELECT 1 FROM imports WHERE id=? AND status='draft')"
  const result = await importJobBatch(db,job,[...cleanup,
    insertSync(db,syncId,undefined,{query:allowed,args:[id]}),
    sql(db,`UPDATE imports SET status='draft',failure_kind=NULL,processed=0,error=NULL WHERE id IN (${allowed}) RETURNING id`,id),
    sql(db,`UPDATE jobs SET state='complete',lease=0 WHERE id=? AND ${reverted}`,job.id,id),
    sql(db,`UPDATE ledger_revision SET revision=revision+1 WHERE id=1 AND ${reverted}`,id),
  ])
  if (!result[cleanup.length+1].results.length) throw new InputError(importRemovalBlocked,409)
  if (result[cleanup.length].meta.changes) await enqueue(env,syncId)
  return false
}

export async function activateRule(env:Bindings,id:string,receipt?:CreationReceipt) {
  const db=env.DB
  if (!await findRule(db,id)) throw new InputError('Rule not found.',404)
  const job=newRuleJob(db,id,{query:`SELECT 1 FROM rules WHERE id=? AND ${familyRules}`,args:[id]})
  const [,queued]=await db.batch([
    sql(db,'UPDATE rules SET active=1,updated_at=? WHERE id=? AND '+familyRules,new Date().toISOString(),id),
    job.statement,...(receipt?[receipt(job.id,{query:"SELECT 1 FROM jobs WHERE id=?",values:[job.id]})]:[]),
  ])
  if (!queued.meta.changes) throw new InputError('Rule not found.',404)
  await enqueue(env,job.id)
  return job.id
}

export async function runRule(env:Bindings,id:string) {
  const rule = await findRule(env.DB,id)
  if (!rule?.active) throw new InputError('Rule is inactive or does not exist.',404)
  const job = newRuleJob(env.DB,rule.id)
  await job.statement.run()
  await enqueue(env,job.id)
}

function complete(db: D1Database, id: string) {
  return sql(db, "UPDATE jobs SET state='complete',lease=0 WHERE id=?", id)
}

async function recordImportJobFailure(db:D1Database,job:Job,kind:'import'|'revert',error:unknown,message:string) {
  if (lostImportClaim(error)) return
  const retry = !(error instanceof InputError) && job.attempts<4
  const statements = retry ? [sql(db,"UPDATE jobs SET state='pending',lease=0 WHERE id=?",job.id)] : [
    sql(db,"UPDATE imports SET status='failed',failure_kind=?,error=? WHERE id=?",kind,message,job.ref),
    sql(db,"UPDATE jobs SET state='failed',lease=0,error=? WHERE id=?",message,job.id),
    touchLedger(db),
  ]
  try {
    await importJobBatch(db,job,statements)
  } catch (failure) {
    if (lostImportClaim(failure)) return
    throw failure
  }
  if (retry) throw error
}

async function syncStep(env:Bindings,job:SyncJob) {
  const db = env.DB
  if (job.sync_scope==='family' && job.cursor!=='children') {
    const rules = newRuleSyncJob(db,'refresh:'+job.sync_family_id,{query:ownsSync,args:[job.id,job.lease]})
    const [children,ruleDispatch,waiting] = await db.batch<{id:string}>([
      createAccountSyncs(db,job),rules.statement,waitForAccountSyncs(db,job),
    ])
    if (ruleDispatch.meta.changes) await enqueue(env,rules.id)
    for (const {id} of children.results) await enqueue(env,id)
    if (waiting.meta.changes && !children.results.length) await enqueue(env,job.id)
    return
  }
  const anotherPass = await performSync(env,job)
  if (anotherPass) await enqueue(env,job.id)
  else if (job.sync_parent_id && await readySyncParent(db,job.sync_parent_id)) await enqueue(env,job.sync_parent_id)
}

export async function processJob(env: Bindings, id: string) {
  const db = env.DB
  const job = await sql(db, `UPDATE jobs SET state='running',lease=unixepoch()+120,attempts=attempts+1
    WHERE id=? AND (state='pending' OR (state='running' AND lease <= unixepoch()))
      AND NOT (${waitingForSyncChildren}) RETURNING *`, id).first<Job>()
  if (!job) return
  try {
    let again = false
    if (job.kind === 'import') again = await importStep(env, job)
    if (job.kind === 'revert') again = await revertStep(env, job)
    if (job.kind === 'rule') {
      for (const delivery of await ruleStep(env,job)) await enqueue(env,delivery)
    }
    if (job.kind === 'auto_categorize') await autoCategorizeJob(env,job)
    if (job.kind === 'auto_detect_merchants') await autoDetectMerchantsJob(env,job)
    if (job.sync_scope && job.sync_family_id) {
      await syncStep(env,{...job,sync_scope:job.sync_scope,sync_family_id:job.sync_family_id})
    } else if (job.kind === 'rebuild') {
      const payload=JSON.parse(job.payload??'{}') as {kind?:string}
      if(payload.kind==='rule_sync') again=await ruleSyncStep(env,job)
      else if(payload.kind==='data_cache_clear') await db.batch([...invalidateHouseholdCache(db,job),completeLeasedJob(db,job)])
      else if(payload.kind==='family_reset') await resetHousehold(db,job)
      else if(payload.kind==='user_purge') await purgeUser(db,job)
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
    if (job.kind==='import' || job.kind==='revert') return recordImportJobFailure(db,job,job.kind,error,message)
    const userPurge = job.kind==='rebuild'&&job.payload===userPurgePayload
    const guarded = job.sync_scope || job.kind==='rule'||job.kind==='auto_categorize'||job.kind==='auto_detect_merchants'||userPurge||
      (job.kind==='rebuild'&&['data_cache_clear','family_reset','rule_sync'].some((kind)=>job.payload===JSON.stringify({kind})))
    const ownership = guarded?" AND state='running' AND lease=?":''
    const lease = guarded?[job.lease]:[]
    if (!known && (job.attempts < 4 || userPurge)) {
      const retry = await sql(db,"UPDATE jobs SET state='pending',lease=0 WHERE id=?"+ownership,job.id,...lease).run()
      if (retry.meta.changes) throw error
      return
    }
    const patch = [sql(db,"UPDATE jobs SET state='failed',lease=0,error=? WHERE id=?"+ownership,message,job.id,...lease)]
    if (job.kind === 'rule') patch.push(sql(db,'DELETE FROM rule_action_scope WHERE job_id=?',job.id))
    if (job.kind === 'account_delete') {
      let previousStatus='active'
      try { previousStatus=String((JSON.parse(job.payload ?? '{}') as {previous_status?:string}).previous_status ?? 'active') } catch {}
      if(!['active','draft','disabled'].includes(previousStatus)) previousStatus='active'
      patch.push(sql(db, "UPDATE accounts SET deletion_status='active',status=?,updated_at=? WHERE id=? AND deletion_status='pending_deletion'", previousStatus,new Date().toISOString(),job.ref))
      patch.push(touchLedger(db))
    }
    await db.batch(patch)
    if (job.sync_parent_id && await readySyncParent(db,job.sync_parent_id)) await enqueue(env,job.sync_parent_id)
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
  await expireSyncs(db).run()
  const jobs = await rows<{ id: string }>(db,
    `SELECT id FROM jobs WHERE (state='pending' OR (state='running' AND lease <= unixepoch()))
      AND NOT (${waitingForSyncChildren}) ORDER BY created_at LIMIT 20`)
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
