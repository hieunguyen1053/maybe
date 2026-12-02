import { strToU8, zipSync } from 'fflate'
import { iso8601Seconds, rows } from '../application_record'
import { Money } from '../../../lib/money'

type Row = Record<string,unknown> & { id:string }
type CsvData = { columns:string[]; query:string; cursorColumn?:string }

const datasets:Record<string,CsvData> = {
  'accounts.csv': {
    columns:['id','name','type','subtype','balance','currency','created_at'],
    query:`SELECT id,name,CASE type WHEN 'other_asset' THEN 'OtherAsset' WHEN 'credit_card' THEN 'CreditCard'
        WHEN 'other_liability' THEN 'OtherLiability' ELSE upper(substr(type,1,1)) || substr(type,2) END AS type,
      subtype,opening_balance AS balance,currency,created_at FROM accounts
      WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND id>? ORDER BY id LIMIT 250`,
  },
  'transactions.csv': {
    columns:['date','account_name','amount','name','category','tags','notes','currency'],
    cursorColumn:'cursor_id',
    query:`SELECT e.id,e.transaction_id AS cursor_id,e.date,a.name AS account_name,e.amount,e.name,c.name AS category,
      COALESCE((SELECT group_concat(t.name, ',') FROM entry_tags et JOIN tags t ON t.id=et.tag_id WHERE et.entry_id=e.id), '') AS tags,
      e.notes,e.currency FROM entries e JOIN accounts a ON a.id=e.account_id
      LEFT JOIN categories c ON c.id=e.category_id WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
      AND e.transaction_id>? AND e.kind IN ('transaction','transfer') ORDER BY e.transaction_id LIMIT 250`,
  },
  'trades.csv': {
    columns:['date','account_name','ticker','quantity','price','amount','currency'],
    cursorColumn:'cursor_id',
    query:`SELECT e.id,e.trade_id AS cursor_id,e.date,a.name AS account_name,s.ticker,e.quantity,e.price,e.amount,COALESCE(e.trade_currency,e.currency) AS currency FROM entries e
      JOIN accounts a ON a.id=e.account_id JOIN securities s ON s.id=e.security_id
      WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND e.kind='trade' AND e.trade_id>? ORDER BY e.trade_id LIMIT 250`,
  },
  'categories.csv': {
    columns:['name','color','parent_category','classification'],
    query:`SELECT c.id,c.name,c.color,p.name AS parent_category,c.classification
      FROM categories c LEFT JOIN categories p ON p.id=c.parent_id
      WHERE c.family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND c.id>? ORDER BY c.id LIMIT 250`,
  },
}

function csv(value:unknown) {
  if(value==null) return ''
  const cell=String(value)
  return !cell || /[,"\r\n]/.test(cell) ? '"'+cell.replaceAll('"','""')+'"' : cell
}

async function readPages(db:D1Database,query:string,each:(row:Row)=>void,cursorColumn='id') {
  let cursor=''
  for(;;) {
    const page=await rows<Row>(db,query,cursor)
    for(const row of page) each(row)
    if(page.length<250) break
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
  const timestamp=String(row.updated_at ?? row.created_at)
  const accountableCreatedAt=String(row.accountable_created_at??row.created_at)
  const accountableUpdatedAt=String(row.accountable_updated_at??timestamp)
  const accountableId=String(row.accountable_id)
  const accountable:Record<string,unknown>={id:accountableId,created_at:accountableCreatedAt,updated_at:accountableUpdatedAt}
  switch (type) {
    case 'vehicle':
      Object.assign(accountable, {
        year: toNumberOrNull(details.year), mileage_value: toNumberOrNull(details.mileage_value),
        mileage_unit: details.mileage_unit ?? 'mi', make: details.make ?? null, model: details.model ?? null,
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
        year_built: toNumberOrNull(details.year_built), area_value: toNumberOrNull(details.area_value), area_unit: details.area_unit ?? 'sqft',
      })
      break
  }
  accountable.locked_attributes = parseObject(details.locked_attributes)
  const amounts=accountAmounts(row,provided)
  return {
    id:row.id,subtype:row.subtype,family_id:row.family_id,name:row.name,created_at:row.created_at,updated_at:timestamp,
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
  if(typeof value!=='string'||!Number.isFinite(Date.parse(value))) throw new Error(`Missing ${label} in family export.`)
  return iso8601Seconds(value)
}

export async function buildFamilyArchive(db:D1Database,created:string,balances:Record<string,AccountAmounts>) {
  const files:Record<string,Uint8Array>={}
  for(const [name,dataset] of Object.entries(datasets)) {
    const lines=[dataset.columns.join(',')]
    await readPages(db,dataset.query,(row)=>{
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
      lines.push(dataset.columns.map((column)=>csv(row[column])).join(','))
    },dataset.cursorColumn)
    files[name]=strToU8(lines.join('\n')+'\n')
  }

  const ndjson:string[]=[]
  const add=async(query:string,serialize:(row:Row)=>{type:string;data:unknown},cursorColumn='id')=>{
    await readPages(db,query,(row)=>ndjson.push(JSON.stringify(serialize(row))),cursorColumn)
  }
  await add(`SELECT a.*,a.id AS cursor_id FROM accounts a
    WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND a.id>? ORDER BY a.id LIMIT 250`,(row)=>({
    type:'Account',data:accountRecord(row,balances[row.id]),
  }))
  await add(`SELECT c.*,c.id AS cursor_id FROM categories c
    WHERE c.family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND c.id>? ORDER BY c.id LIMIT 250`,(row)=>({type:'Category',data:{
    id:row.id,name:row.name,color:row.color,family_id:row.family_id,created_at:row.created_at,updated_at:row.updated_at,
    parent_id:row.parent_id,classification:row.classification,lucide_icon:row.icon,
  }}))
  await add(`SELECT t.*,t.id AS cursor_id FROM tags t
    WHERE t.family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND t.id>? ORDER BY t.id LIMIT 250`,(row)=>({type:'Tag',data:{
    id:row.id,name:row.name,color:row.color,family_id:row.family_id,created_at:row.created_at,updated_at:row.updated_at,
  }}))
  await add(`SELECT m.*,m.id AS cursor_id FROM merchants m
    WHERE m.family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND m.type='FamilyMerchant' AND m.id>? ORDER BY m.id LIMIT 250`,(row)=>({type:'Merchant',data:{
    id:row.id,name:row.name,color:row.color,family_id:row.family_id,created_at:row.created_at,updated_at:row.updated_at,
    logo_url:row.logo_url,website_url:row.website_url,type:row.type,source:row.source,provider_merchant_id:row.provider_merchant_id,
  }}))
  await add(`SELECT e.id,e.transaction_id AS cursor_id,e.transaction_id,e.transaction_kind,e.account_id,e.date,e.amount,e.currency,e.name,e.notes,e.excluded,e.category_id,e.merchant_id,e.kind,
      e.created_at,e.updated_at,e.transaction_created_at,e.transaction_updated_at,
      (SELECT json_group_array(et.tag_id) FROM entry_tags et WHERE et.entry_id=e.id) AS tag_ids_json
    FROM entries e JOIN accounts a ON a.id=e.account_id
    WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
      AND e.kind IN ('transaction','transfer') AND e.transaction_id>? ORDER BY e.transaction_id LIMIT 250`,(row)=>{
      const tagIds=parseArray(row.tag_ids_json)
      return {type:'Transaction',data:{id:row.transaction_id??row.id,entry_id:row.id,account_id:row.account_id,date:row.date,amount:railsDecimalString(row.amount,'Transaction amount'),currency:row.currency,
        name:row.name,notes:row.notes,excluded:Boolean(row.excluded),category_id:row.category_id,merchant_id:row.merchant_id,tag_ids:tagIds,kind:row.transaction_kind,
        created_at:row.transaction_created_at??row.created_at,updated_at:row.transaction_updated_at??row.updated_at}}
    },'cursor_id')
  await add(`SELECT e.id,e.trade_id AS cursor_id,e.trade_id,e.account_id,e.security_id,s.ticker,e.date,e.quantity AS qty,e.price,e.amount,
      COALESCE(e.trade_currency,e.currency) AS currency,
      e.created_at,e.updated_at,e.trade_created_at,e.trade_updated_at
    FROM entries e JOIN accounts a ON a.id=e.account_id JOIN securities s ON s.id=e.security_id
    WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND e.kind='trade' AND e.trade_id>? ORDER BY e.trade_id LIMIT 250`,(row)=>({
      type:'Trade',data:{id:row.trade_id??row.id,entry_id:row.id,account_id:row.account_id,security_id:row.security_id,ticker:row.ticker,date:row.date,
        qty:railsDecimalString(row.qty,'Trade quantity'),price:railsDecimalString(row.price,'Trade price'),amount:railsDecimalString(row.amount,'Trade amount'),currency:row.currency,
        created_at:row.trade_created_at??row.created_at,updated_at:row.trade_updated_at??row.updated_at},
    }),'cursor_id')
  await add(`SELECT e.id,e.valuation_id,e.account_id,e.date,e.amount,e.currency,e.name,e.created_at,e.updated_at
    FROM entries e JOIN accounts a ON a.id=e.account_id
    WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND e.kind='valuation' AND e.id>? ORDER BY e.id LIMIT 250`,(row)=>({
      type:'Valuation',data:{id:row.valuation_id??row.id,entry_id:row.id,account_id:row.account_id,date:row.date,amount:railsDecimalString(row.amount,'Valuation amount'),currency:row.currency,
        name:row.name,created_at:row.created_at,updated_at:row.updated_at},
    }))
  await add(`SELECT b.id,b.family_id,b.start_date,b.end_date,b.budgeted_spending,b.expected_income,b.currency,b.created_at,b.updated_at
    FROM budgets b WHERE b.family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND b.id>? ORDER BY b.id LIMIT 250`,(row)=>({
      type:'Budget',data:{id:row.id,family_id:row.family_id,start_date:row.start_date,end_date:row.end_date,
        budgeted_spending:row.budgeted_spending===null ? null : railsDecimalString(row.budgeted_spending,'Budget spending'),
        expected_income:row.expected_income===null ? null : railsDecimalString(row.expected_income,'Budget income'),
        currency:row.currency,created_at:row.created_at,updated_at:row.updated_at},
    }))
  await add(`SELECT bc.id,bc.id AS cursor_id,b.id AS budget_id,bc.category_id,bc.amount,bc.currency,bc.created_at,bc.updated_at
      FROM budget_categories bc JOIN budgets b ON b.month=bc.month
      WHERE b.family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND bc.id>? ORDER BY bc.id LIMIT 250`,(row)=>({
      type:'BudgetCategory',data:{id:row.id,budget_id:row.budget_id,category_id:row.category_id,budgeted_spending:railsDecimalString(row.amount,'Budget category spending'),
        currency:row.currency,created_at:row.created_at,updated_at:row.updated_at},
    }))
  files['all.ndjson']=strToU8(ndjson.join('\n'))
  return zipSync(files,{mtime:new Date(created),level:3})
}

function parseArray(value:unknown):string[] {
  if(typeof value!=='string') return []
  try { const parsed=JSON.parse(value); return Array.isArray(parsed)?parsed.filter((item)=>typeof item==='string'):[] } catch { return [] }
}
