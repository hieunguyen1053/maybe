import { strToU8, Zip, ZipDeflate } from 'fflate'
import { iso8601Seconds, rows } from '../application_record'
import { Money } from '../../../lib/money'

type Row = Record<string,unknown> & { id:string }
type ExportPage = {query:string;cursorColumn?:string}
type CsvData = ExportPage & {columns:string[]}

const pageRows=250
const pageBytes=2_000_000
const family='(SELECT family_id FROM family_preferences WHERE id=1)'
const accountsSource=`FROM export_accounts a WHERE a.family_id=${family}`
const transactionsSource=`FROM export_entries e JOIN export_accounts a ON a.id=e.account_id
  LEFT JOIN categories c ON c.id=e.category_id AND c.family_id=a.family_id
  WHERE a.family_id=${family} AND e.kind IN ('transaction','transfer')`
const tradesSource=`FROM export_entries e JOIN export_accounts a ON a.id=e.account_id JOIN securities s ON s.id=e.security_id
  WHERE a.family_id=${family} AND e.kind='trade'`
const categoriesSource=`FROM categories c LEFT JOIN categories p ON p.id=c.parent_id AND p.family_id=c.family_id
  WHERE c.family_id=${family}`
const tagsSource=`FROM tags t WHERE t.family_id=${family}`
const merchantsSource=`FROM merchants m WHERE m.family_id=${family} AND m.type='FamilyMerchant'`
const valuationsSource=`FROM export_entries e JOIN export_accounts a ON a.id=e.account_id
  WHERE a.family_id=${family} AND e.kind='valuation'`

function textBytes(...fields:string[]) {
  return fields.map((field)=>`COALESCE(length(CAST(${field} AS BLOB)),0)`).join(' + ')
}

const accountText=textBytes('a.name','a.details','a.locked_attributes')
const categoryText=textBytes('c.name','p.name')
const tradeText=textBytes('a.name','s.ticker')
const transactionText=`${textBytes('a.name','e.name','e.notes','c.name')} + COALESCE((
  SELECT SUM(${textBytes('t.name','t.id')} + 3) FROM entry_tags et JOIN tags t ON t.id=et.tag_id
  WHERE et.entry_id=e.id AND t.family_id=a.family_id
),0)`

function textPage(columns:string,source:string,key:string,bytes:string):ExportPage {
  // Select and size the keys before returning any long text to the Worker.
  // Always admit the first row so a large record can advance the cursor.
  return {cursorColumn:'export_key',query:`
    WITH candidates AS MATERIALIZED (
      SELECT ${key} AS page_key, ${bytes} + 512 AS bytes
      ${source} AND ${key}>? ORDER BY ${key} LIMIT ${pageRows}
    ), page AS (
      SELECT page_key,SUM(bytes) OVER (ORDER BY page_key) AS total_bytes,ROW_NUMBER() OVER (ORDER BY page_key) AS position
      FROM candidates
    )
    SELECT ${columns},${key} AS export_key,(SELECT COUNT(*) FROM candidates) AS candidate_count
    ${source} AND ${key} IN (SELECT page_key FROM page WHERE total_bytes<=${pageBytes} OR position=1)
    ORDER BY ${key}`}
}

const datasets:Record<string,CsvData> = {
  'accounts.csv': {
    columns:['id','name','type','subtype','balance','currency','created_at'],
    ...textPage(`a.id,a.name,CASE type WHEN 'other_asset' THEN 'OtherAsset' WHEN 'credit_card' THEN 'CreditCard'
        WHEN 'other_liability' THEN 'OtherLiability' ELSE upper(substr(type,1,1)) || substr(type,2) END AS type,
      a.subtype,a.opening_balance AS balance,a.currency,a.created_at`,accountsSource,'a.id',accountText),
  },
  'transactions.csv': {
    columns:['date','account_name','amount','name','category','tags','notes','currency'],
    ...textPage(`e.id,e.date,a.name AS account_name,e.amount,e.name,c.name AS category,
      COALESCE((SELECT group_concat(name, ',') FROM (
        SELECT t.name FROM entry_tags et JOIN tags t ON t.id=et.tag_id
        WHERE et.entry_id=e.id AND t.family_id=a.family_id ORDER BY et.rowid
      )), '') AS tags,
      e.notes,e.currency`,transactionsSource,'e.transaction_id',transactionText),
  },
  'trades.csv': {
    columns:['date','account_name','ticker','quantity','price','amount','currency'],
    ...textPage(`e.id,e.date,a.name AS account_name,s.ticker,e.quantity,e.price,e.amount,COALESCE(e.trade_currency,e.currency) AS currency`,
      tradesSource,'e.trade_id',tradeText),
  },
  'categories.csv': {
    columns:['name','color','parent_category','classification'],
    ...textPage('c.id,c.name,c.color,p.name AS parent_category,c.classification',categoriesSource,'c.id',categoryText),
  },
}

function csv(value:unknown) {
  if(value==null) return ''
  const cell=String(value)
  return !cell || /[,"\r\n]/.test(cell) ? '"'+cell.replaceAll('"','""')+'"' : cell
}

async function readPages(db:D1Database,{query,cursorColumn='id'}:ExportPage,eachPage:(page:Row[])=>Promise<void>) {
  let cursor=''
  for(;;) {
    const page=await rows<Row>(db,query,cursor)
    if(!page.length) break
    await eachPage(page)
    const candidateCount = page[0].candidate_count
    if(page.length<pageRows && (candidateCount===undefined || candidateCount===page.length)) break
    const nextCursor=page[page.length-1][cursorColumn]
    if(typeof nextCursor!=='string') throw new Error(`Missing ${cursorColumn} in family export page.`)
    cursor=nextCursor
  }
}

function parseObject(value:unknown):Record<string,unknown> {
  if(typeof value==='string') {
    try { value=JSON.parse(value) } catch { return {} }
  }
  return value && typeof value==='object' && !Array.isArray(value) ? value as Record<string,unknown> : {}
}

function accountableName(type:string) {
  return ({other_asset:'OtherAsset',credit_card:'CreditCard',other_liability:'OtherLiability'} as Record<string,string>)[type]
    ?? type.charAt(0).toUpperCase()+type.slice(1)
}

type AccountAmounts = string | {balance:string;cash:string}

function accountAmounts(row:Row,provided:AccountAmounts|undefined) {
  if(typeof provided==='string') return {balance:provided,cash:provided}
  if(provided) return provided
  const opening=String(row.balance??row.opening_balance??'0')
  return {balance:opening,cash:opening}
}

function accountRecord(row:Row,provided:AccountAmounts|undefined) {
  const details=parseObject(row.details)
  const type=String(row.type)
  const timestamp = railsTimestamp(row.updated_at||row.created_at)
  const accountableCreatedAt = railsTimestamp(row.accountable_created_at||row.created_at)
  const accountableUpdatedAt = railsTimestamp(row.accountable_updated_at||timestamp)
  const accountableId=String(row.accountable_id)
  const accountable:Record<string,unknown>={id:accountableId,created_at:accountableCreatedAt,updated_at:accountableUpdatedAt}
  switch (type) {
    case 'vehicle':
      Object.assign(accountable, {
        year: toNumberOrNull(details.year), mileage_value: toNumberOrNull(details.mileage_value),
        mileage_unit: Object.hasOwn(details,'mileage_unit')?details.mileage_unit:'mi', make: details.make ?? null, model: details.model ?? null,
      })
      break
    case 'credit_card':
      Object.assign(accountable, {
        available_credit: toDecimalStringOrNull(details.available_credit), minimum_payment: toDecimalStringOrNull(details.minimum_payment),
        apr: toDecimalStringOrNull(details.apr), expiration_date: details.expiration_date ?? null, annual_fee: toDecimalStringOrNull(details.annual_fee),
      })
      break
    case 'loan':
      Object.assign(accountable, {
        rate_type: details.rate_type ?? null, interest_rate: toDecimalStringOrNull(details.interest_rate),
        term_months: toNumberOrNull(details.term_months), initial_balance: toDecimalStringOrNull(details.initial_balance),
      })
      break
    case 'property':
      Object.assign(accountable, {
        year_built: toNumberOrNull(details.year_built), area_value: toNumberOrNull(details.area_value),
        area_unit: Object.hasOwn(details,'area_unit')?details.area_unit:'sqft',
      })
      break
  }
  accountable.locked_attributes = parseObject(details.locked_attributes)
  const amounts=accountAmounts(row,provided)
  return {
    id:row.id,subtype:row.subtype,family_id:row.family_id,name:row.name,created_at:railsTimestamp(row.created_at),updated_at:timestamp,
    accountable_type:accountableName(type),accountable_id:accountableId,balance:railsDecimalString(amounts.balance,'account balance'),currency:row.currency,
    classification:row.classification,import_id:row.import_id??null,plaid_account_id:null,cash_balance:railsDecimalString(amounts.cash,'account cash balance'),
    locked_attributes:parseObject(row.locked_attributes),status:row.status??(row.active?'active':'disabled'),accountable,
  }
}

function toNumberOrNull(value:unknown) {
  if(value===undefined||value===null||value==='') return null
  const amount=Number(value)
  return Number.isFinite(amount)?amount:null
}

function toDecimalStringOrNull(value:unknown) {
  if(value===undefined||value===null||value==='') return null
  try { return railsDecimalString(value) } catch { return String(value) }
}

function railsDecimalString(value:unknown,label='decimal') {
  if(value===undefined||value===null||value==='') throw new Error(`Missing ${label} in family export.`)
  const normalized=new Money(String(value)).toFixed()
  return normalized.includes('.')?normalized:normalized+'.0'
}

function railsIso8601(value:unknown,label='timestamp') {
  return iso8601Seconds(railsTimestamp(value,label))
}

function railsTimestamp(value:unknown,label='timestamp') {
  if (typeof value!=='string') throw new Error(`Missing ${label} in family export.`)
  const iso = value.replace(' ','T')
  const instant = new Date(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(iso)?iso+'Z':iso)
  if (!Number.isFinite(instant.getTime())) throw new Error(`Missing ${label} in family export.`)
  return instant.toISOString()
}

function timestamps(row:Row,recordType?:'transaction'|'trade') {
  const created = recordType ? row[recordType+'_created_at']||row.created_at : row.created_at
  const updated = recordType ? row[recordType+'_updated_at']||row.updated_at : row.updated_at
  const createdAt = created?railsTimestamp(created):null
  return {created_at:createdAt,updated_at:updated?railsTimestamp(updated):createdAt}
}

type ArchiveSink = (bytes:Uint8Array)=>void|Promise<void>

export async function streamFamilyArchive(db:D1Database,created:string,balances:Record<string,AccountAmounts>,sink:ArchiveSink) {
  const output:Uint8Array[] = []
  const zip = new Zip((error,bytes)=>{
    if (error) throw error
    if (bytes.byteLength) output.push(bytes)
  })
  async function drain() {
    for (const bytes of output.splice(0)) await sink(bytes)
  }
  function addFile(name:string) {
    const file = new ZipDeflate(name,{level:3})
    file.mtime = new Date(created)
    zip.add(file)
    return file
  }
  async function finish(file:ZipDeflate) {
    file.push(new Uint8Array(0),true)
    await drain()
  }

  for (const [name,dataset] of Object.entries(datasets)) {
    const file = addFile(name)
    file.push(strToU8(dataset.columns.join(',')+'\n'))
    await drain()
    await readPages(db,dataset,async(page)=>{
      const lines = page.map((row)=>{
        if(name==='accounts.csv') {
          row.balance=railsDecimalString(accountAmounts(row,balances[row.id]).balance,'accounts.csv balance')
          row.created_at=railsIso8601(row.created_at,'accounts.csv created_at')
        }
        if(name==='transactions.csv') row.amount=railsDecimalString(row.amount,'transactions.csv amount')
        if(name==='trades.csv') {
          row.quantity=railsDecimalString(row.quantity,'trades.csv quantity')
          row.price=railsDecimalString(row.price,'trades.csv price')
          row.amount=railsDecimalString(row.amount,'trades.csv amount')
        }
        return dataset.columns.map((column)=>csv(row[column])).join(',')
      })
      file.push(strToU8(lines.join('\n')+'\n'))
      await drain()
    })
    await finish(file)
  }

  const ndjson = addFile('all.ndjson')
  let firstLine = true
  const add = async(page:ExportPage,serialize:(row:Row)=>{type:string;data:unknown})=>{
    await readPages(db,page,async(page)=>{
      const lines = page.map((row)=>JSON.stringify(serialize(row))).join('\n')
      ndjson.push(strToU8(firstLine?lines:'\n'+lines))
      firstLine = false
      await drain()
    })
  }
  await add(textPage('a.*',accountsSource,'a.id',accountText),(row)=>({
    type:'Account',data:accountRecord(row,balances[row.id]),
  }))
  await add(textPage('c.*',categoriesSource,'c.id',categoryText),(row)=>({type:'Category',data:{
    id:row.id,name:row.name,color:row.color,family_id:row.family_id,...timestamps(row),
    parent_id:row.parent_id,classification:row.classification,lucide_icon:row.icon,
  }}))
  await add(textPage('t.*',tagsSource,'t.id',textBytes('t.name')),(row)=>({type:'Tag',data:{
    id:row.id,name:row.name,color:row.color,family_id:row.family_id,...timestamps(row),
  }}))
  await add(textPage('m.*',merchantsSource,'m.id',textBytes('m.name','m.logo_url','m.website_url')),(row)=>({type:'Merchant',data:{
    id:row.id,name:row.name,color:row.color,family_id:row.family_id,...timestamps(row),
    logo_url:row.logo_url,website_url:row.website_url,source:row.source,provider_merchant_id:row.provider_merchant_id,
  }}))
  await add(textPage(`e.id,e.transaction_id,e.transaction_kind,e.account_id,e.date,e.amount,e.currency,e.name,e.notes,e.excluded,e.category_id,e.merchant_id,
      e.created_at,e.updated_at,e.transaction_created_at,e.transaction_updated_at,
      (SELECT json_group_array(id) FROM (
        SELECT t.id FROM entry_tags et JOIN tags t ON t.id=et.tag_id
        WHERE et.entry_id=e.id AND t.family_id=a.family_id ORDER BY et.rowid
      )) AS tag_ids_json`,transactionsSource,'e.transaction_id',transactionText),(row)=>{
      const tagIds=parseArray(row.tag_ids_json)
      return {type:'Transaction',data:{id:row.transaction_id??row.id,entry_id:row.id,account_id:row.account_id,date:row.date,amount:railsDecimalString(row.amount,'Transaction amount'),currency:row.currency,
        name:row.name,notes:row.notes,excluded:Boolean(row.excluded),category_id:row.category_id,merchant_id:row.merchant_id,tag_ids:tagIds,kind:row.transaction_kind,
        ...timestamps(row,'transaction')}}
    })
  await add(textPage(`e.id,e.trade_id,e.account_id,e.security_id,s.ticker,e.date,e.quantity AS qty,e.price,e.amount,
      COALESCE(e.trade_currency,e.currency) AS currency,
      e.created_at,e.updated_at,e.trade_created_at,e.trade_updated_at`,tradesSource,'e.trade_id',tradeText),(row)=>({
      type:'Trade',data:{id:row.trade_id??row.id,entry_id:row.id,account_id:row.account_id,security_id:row.security_id,ticker:row.ticker,date:row.date,
        qty:railsDecimalString(row.qty,'Trade quantity'),price:railsDecimalString(row.price,'Trade price'),amount:railsDecimalString(row.amount,'Trade amount'),currency:row.currency,
        ...timestamps(row,'trade')},
    }))
  await add(textPage('e.id,e.valuation_id,e.account_id,e.date,e.amount,e.currency,e.name,e.created_at,e.updated_at',
    valuationsSource,'e.id',textBytes('e.name')),(row)=>({
      type:'Valuation',data:{id:row.valuation_id??row.id,entry_id:row.id,account_id:row.account_id,date:row.date,amount:railsDecimalString(row.amount,'Valuation amount'),currency:row.currency,
        name:row.name,...timestamps(row)},
    }))
  await add({query:`SELECT b.id,b.family_id,b.start_date,b.end_date,b.budgeted_spending,b.expected_income,b.currency,b.created_at,b.updated_at
    FROM budgets b WHERE b.family_id=${family} AND b.id>? ORDER BY b.id LIMIT ${pageRows}`},(row)=>({
      type:'Budget',data:{id:row.id,family_id:row.family_id,start_date:row.start_date,end_date:row.end_date,
        budgeted_spending:row.budgeted_spending===null ? null : railsDecimalString(row.budgeted_spending,'Budget spending'),
        expected_income:row.expected_income===null ? null : railsDecimalString(row.expected_income,'Budget income'),
        currency:row.currency,...timestamps(row)},
    }))
  await add({query:`SELECT bc.id,b.id AS budget_id,bc.category_id,bc.amount,bc.currency,bc.created_at,bc.updated_at
      FROM budget_categories bc JOIN budgets b ON b.month=bc.month
      WHERE b.family_id=${family} AND bc.id>? ORDER BY bc.id LIMIT ${pageRows}`},(row)=>({
      type:'BudgetCategory',data:{id:row.id,budget_id:row.budget_id,category_id:row.category_id,budgeted_spending:railsDecimalString(row.amount,'Budget category spending'),
        currency:row.currency,...timestamps(row)},
    }))
  await finish(ndjson)
  zip.end()
  await drain()
}

export async function buildFamilyArchive(db:D1Database,created:string,balances:Record<string,AccountAmounts>) {
  const parts:Uint8Array[] = []
  let length = 0
  await streamFamilyArchive(db,created,balances,(bytes)=>{parts.push(bytes);length+=bytes.byteLength})
  const archive = new Uint8Array(length)
  let offset = 0
  for (const bytes of parts) {
    archive.set(bytes,offset)
    offset += bytes.byteLength
  }
  return archive
}

function parseArray(value:unknown):string[] {
  if(typeof value!=='string') return []
  try { const parsed=JSON.parse(value); return Array.isArray(parsed)?parsed.filter((item)=>typeof item==='string'):[] } catch { return [] }
}
