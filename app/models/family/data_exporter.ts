import { strToU8, zipSync } from 'fflate'
import { rows } from '../application_record'

type Row = Record<string,unknown> & { id:string }
type CsvData = { columns:string[]; query:string }

const datasets:Record<string,CsvData> = {
  'accounts.csv': {
    columns:['id','name','type','subtype','balance','currency','created_at'],
    query:`SELECT id,name,CASE type WHEN 'other_asset' THEN 'OtherAsset' WHEN 'credit_card' THEN 'CreditCard'
        WHEN 'other_liability' THEN 'OtherLiability' ELSE upper(substr(type,1,1)) || substr(type,2) END AS type,
      subtype,opening_balance AS balance,currency,created_at FROM visible_accounts
      WHERE id>? ORDER BY id LIMIT 250`,
  },
  'transactions.csv': {
    columns:['date','account_name','amount','name','category','tags','notes','currency'],
    query:`SELECT e.id,e.date,a.name AS account_name,e.amount,e.name,c.name AS category,
      (SELECT group_concat(t.name, ',') FROM entry_tags et JOIN tags t ON t.id=et.tag_id WHERE et.entry_id=e.id) AS tags,
      e.notes,e.currency FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
      LEFT JOIN categories c ON c.id=e.category_id WHERE e.id>? AND e.kind IN ('transaction','transfer') ORDER BY e.id LIMIT 250`,
  },
  'trades.csv': {
    columns:['date','account_name','ticker','quantity','price','amount','currency'],
    query:`SELECT e.id,e.date,a.name AS account_name,s.ticker,e.quantity,e.price,e.amount,e.currency FROM ledger e
      JOIN visible_accounts a ON a.id=e.account_id JOIN securities s ON s.id=e.security_id
      WHERE e.kind='trade' AND e.id>? ORDER BY e.id LIMIT 250`,
  },
  'categories.csv': {
    columns:['name','color','parent_category','classification'],
    query:`SELECT c.id,c.name,c.color,p.name AS parent_category,c.classification
      FROM categories c LEFT JOIN categories p ON p.id=c.parent_id WHERE c.id>? ORDER BY c.id LIMIT 250`,
  },
}

function csv(value:unknown) {
  if(value==null) return ''
  const cell=String(value)
  return !cell || /[,"\r\n]/.test(cell) ? '"'+cell.replaceAll('"','""')+'"' : cell
}

async function readPages(db:D1Database,query:string,each:(row:Row)=>void) {
  let cursor=''
  for(;;) {
    const page=await rows<Row>(db,query,cursor)
    for(const row of page) each(row)
    if(page.length<250) break
    cursor=page[page.length-1].id
  }
}

function parseObject(value:unknown):Record<string,unknown> {
  if(typeof value==='string') {
    try { const parsed=JSON.parse(value); return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:{} } catch {}
  }
  return {}
}

function accountableName(type:string) {
  return ({other_asset:'OtherAsset',credit_card:'CreditCard',other_liability:'OtherLiability'} as Record<string,string>)[type]
    ?? type.charAt(0).toUpperCase()+type.slice(1)
}

function accountRecord(row:Row,balance:string|undefined) {
  const details=parseObject(row.details)
  const type=String(row.type)
  const accountable:Record<string,unknown>={...details}
  if(type==='property') {
    const addressKeys=['line1','locality','region','postal_code','country']
    const address=Object.fromEntries(addressKeys.filter((key)=>details[key]!==undefined).map((key)=>[key,details[key]]))
    for(const key of addressKeys) delete accountable[key]
    accountable.address=address
  }
  return {
    id:row.id,name:row.name,balance:balance??row.opening_balance,currency:row.currency,
    classification:row.classification,active:row.active,subtype:row.subtype,
    accountable_type:accountableName(type),accountable:{...accountable},created_at:row.created_at,
  }
}

export async function buildFamilyArchive(db:D1Database,created:string,balances:Record<string,string>) {
  const files:Record<string,Uint8Array>={}
  for(const [name,dataset] of Object.entries(datasets)) {
    const lines=[dataset.columns.join(',')]
    await readPages(db,dataset.query,(row)=>{
      if(name==='accounts.csv') row.balance=balances[row.id]??row.balance
      lines.push(dataset.columns.map((column)=>csv(row[column])).join(','))
    })
    files[name]=strToU8(lines.join('\n')+'\n')
  }

  const ndjson:string[]=[]
  const add=async(query:string,serialize:(row:Row)=>{type:string;data:unknown})=>{
    await readPages(db,query,(row)=>ndjson.push(JSON.stringify(serialize(row))))
  }
  await add(`SELECT a.*,a.id AS cursor_id FROM visible_accounts a WHERE a.id>? ORDER BY a.id LIMIT 250`,(row)=>({
    type:'Account',data:accountRecord(row,balances[row.id]),
  }))
  await add(`SELECT c.*,c.id AS cursor_id FROM categories c WHERE c.id>? ORDER BY c.id LIMIT 250`,(row)=>({type:'Category',data:row}))
  await add(`SELECT t.*,t.id AS cursor_id FROM tags t WHERE t.id>? ORDER BY t.id LIMIT 250`,(row)=>({type:'Tag',data:row}))
  await add(`SELECT m.*,m.id AS cursor_id FROM merchants m WHERE m.id>? ORDER BY m.id LIMIT 250`,(row)=>({type:'Merchant',data:row}))
  await add(`SELECT e.id,e.id AS cursor_id,e.account_id,e.date,e.amount,e.currency,e.name,e.notes,e.excluded,e.category_id,e.merchant_id,e.kind,
      e.created_at,e.updated_at,t.payment_type,
      (SELECT json_group_array(et.tag_id) FROM entry_tags et WHERE et.entry_id=e.id) AS tag_ids_json
    FROM ledger e LEFT JOIN transfers t ON t.id=e.transfer_id
    WHERE e.kind IN ('transaction','transfer') AND e.id>? ORDER BY e.id LIMIT 250`,(row)=>{
      const tagIds=parseArray(row.tag_ids_json)
      const kind=row.kind==='transfer' && !String(row.amount).startsWith('-')
        ? (row.payment_type==='loan_payment'?'loan_payment':row.payment_type==='cc_payment'?'cc_payment':'funds_movement')
        : row.kind==='transfer' ? 'funds_movement' : 'standard'
      return {type:'Transaction',data:{id:row.id,entry_id:row.id,account_id:row.account_id,date:row.date,amount:row.amount,currency:row.currency,
        name:row.name,notes:row.notes,excluded:row.excluded,category_id:row.category_id,merchant_id:row.merchant_id,tag_ids:tagIds,kind,
        created_at:row.created_at,updated_at:row.updated_at}}
    })
  await add(`SELECT e.id,e.id AS cursor_id,e.account_id,e.security_id,s.ticker,e.date,e.quantity AS qty,e.price,e.amount,e.currency,e.created_at,e.updated_at
    FROM ledger e JOIN securities s ON s.id=e.security_id WHERE e.kind='trade' AND e.id>? ORDER BY e.id LIMIT 250`,(row)=>({
      type:'Trade',data:{id:row.id,entry_id:row.id,account_id:row.account_id,security_id:row.security_id,ticker:row.ticker,date:row.date,
        qty:row.qty,price:row.price,amount:row.amount,currency:row.currency,created_at:row.created_at,updated_at:row.updated_at},
    }))
  await add(`SELECT e.id,e.id AS cursor_id,e.account_id,e.date,e.amount,e.currency,e.name,e.created_at,e.updated_at,e.valuation_type
    FROM ledger e WHERE e.kind='valuation' AND e.id>? ORDER BY e.id LIMIT 250`,(row)=>({
      type:'Valuation',data:{id:row.id,entry_id:row.id,account_id:row.account_id,date:row.date,amount:row.amount,currency:row.currency,
        name:row.name,kind:row.valuation_type,created_at:row.created_at,updated_at:row.updated_at},
    }))
  await add(`SELECT b.month AS id,b.month AS cursor_id,b.expected_income,b.budgeted_spending
    FROM budgets b WHERE b.month>? ORDER BY b.month LIMIT 250`,(row)=>{
      const [year,month]=String(row.id).split('-').map(Number)
      return {type:'Budget',data:{id:row.id,start_date:`${row.id}-01`,end_date:new Date(Date.UTC(year,month,0)).toISOString().slice(0,10),
        currency:'VND',expected_income:row.expected_income,budgeted_spending:row.budgeted_spending}}
    })
  await add(`SELECT bc.month || ':' || bc.category_id AS id,bc.month || ':' || bc.category_id AS cursor_id,
      bc.month,bc.category_id,bc.amount FROM budget_categories bc WHERE bc.month || ':' || bc.category_id>? ORDER BY cursor_id LIMIT 250`,(row)=>({
      type:'BudgetCategory',data:{id:row.id,budget_id:row.month,category_id:row.category_id,budgeted_spending:row.amount,currency:'VND'},
    }))
  files['all.ndjson']=strToU8(ndjson.length?ndjson.join('\n')+'\n':'')
  return zipSync(files,{mtime:new Date(created),level:3})
}

function parseArray(value:unknown):string[] {
  if(typeof value!=='string') return []
  try { const parsed=JSON.parse(value); return Array.isArray(parsed)?parsed.filter((item)=>typeof item==='string'):[] } catch { return [] }
}
