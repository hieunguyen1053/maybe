import type { Bindings } from '../../config/worker_types'
import { InputError, rows, sql } from '../models/application_record'
import { recordEnrichments } from '../models/data_enrichment'
import { ownsJob } from '../models/family/transaction_enrichment'
import type { Entry } from '../models/ledger'
import { actionsFor, familyRules, findRule, matchesRule, ruleTransactions, type Rule, type RuleAction } from '../models/rule'

type RuleQueueJob = {id:string;ref:string;payload:string|null;cursor:string;lease:number}
type Execution = {version:1;rule:Rule;actionIndex:number;enrichmentIds?:string[]}
const batchSize = 20
const aiKind = { ai_category:'auto_categorize', ai_merchant:'auto_detect_merchants' } as const

function progress(db:D1Database,job:RuleQueueJob,done:boolean,cursor:string,payload:string|null) {
  return sql(db,`UPDATE jobs SET state=?,cursor=?,payload=?,lease=0,attempts=0
    WHERE id=? AND state='running' AND lease=?`,done?'complete':'pending',cursor,payload,job.id,job.lease)
}

function page(db:D1Database,rule:Rule,cursor:string) {
  return rows<Entry>(db,`SELECT e.* FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
    WHERE ${ruleTransactions} AND (? IS NULL OR e.date>=?) AND e.id>? ORDER BY e.id LIMIT ?`,
    rule.effective_date,rule.effective_date,cursor,batchSize)
}

function enrichmentIds(env:Bindings,kind:keyof typeof aiKind,entries:Entry[]) {
  if (!env.OPENAI_API_KEY) throw new InputError('OpenAI is unavailable for this rule.')
  return entries.flatMap((entry)=>{
    const locked = kind==='ai_category'?entry.category_locked:entry.merchant_locked
    return !locked && entry.transaction_id ? [entry.transaction_id] : []
  })
}

function enrichmentJob(db:D1Database,job:RuleQueueJob,actionId:string,kind:keyof typeof aiKind,ids:string[],offset=0) {
  const id = [job.id,actionId,job.cursor,offset].join(':')
  return {id,statement:sql(db,`INSERT INTO jobs(id,kind,ref,payload)
    SELECT ?,?,family_id,? FROM family_preferences WHERE id=1 AND ${ownsJob} ON CONFLICT(id) DO NOTHING`,
  id,aiKind[kind],JSON.stringify(ids),job.id,job.lease)}
}

function directStatements(db:D1Database,job:RuleQueueJob,action:RuleAction,entries:Entry[]) {
  if (!entries.length || action.kind==='ai_category' || action.kind==='ai_merchant') return []
  const ids = JSON.stringify(entries.map(({id})=>id))
  const lease = [job.id,job.lease] as const
  const selection = `id IN (SELECT value FROM json_each(?)) AND ${ownsJob}`
  const now = new Date().toISOString()
  if (action.kind==='tag') {
    const eligible = `tag_locked=0 AND ${selection} AND NOT (
      (SELECT COUNT(*) FROM entry_tags current_tags WHERE current_tags.entry_id=entries.id)=1
      AND EXISTS(SELECT 1 FROM entry_tags current_tags WHERE current_tags.entry_id=entries.id AND current_tags.tag_id=?))`
    const unlocked = `SELECT id FROM entries WHERE ${eligible}`
    return [recordEnrichments(db,'rule','Transaction','tag_ids',
      `SELECT transaction_id AS id,json_array(?) AS value FROM entries WHERE ${eligible}`,[action.value,ids,...lease,action.value]),
      sql(db,`UPDATE entries SET updated_at=? WHERE ${eligible}`,now,ids,...lease,action.value),
      sql(db,`DELETE FROM entry_tags WHERE entry_id IN (${unlocked})`,ids,...lease,action.value),
      sql(db,`INSERT OR IGNORE INTO entry_tags(entry_id,tag_id) SELECT id,? FROM entries WHERE ${eligible}`,
        action.value,ids,...lease,action.value)]
  }
  const columns = {category:['category_id','category_locked'],merchant:['merchant_id','merchant_locked'],rename:['name','name_locked']} as const
  const [column,lock] = columns[action.kind]
  const existingMerchant = `EXISTS(SELECT 1 FROM merchants WHERE id=? AND type='FamilyMerchant' AND ${familyRules})`
  const eligible = `${lock}=0 AND ${selection} AND ${column} IS NOT ?${action.kind==='merchant'?' AND '+existingMerchant:''}`
  const bindings = [ids,...lease,action.value,...(action.kind==='merchant'?[action.value]:[])]
  return [recordEnrichments(db,'rule',action.kind==='rename'?'Entry':'Transaction',column,
    `SELECT ${action.kind==='rename'?'id':'transaction_id'} AS id,json_quote(?) AS value FROM entries WHERE ${eligible}`,[action.value,...bindings]),
    sql(db,`UPDATE entries SET ${column}=?,updated_at=? WHERE ${eligible}`,action.value,now,...bindings)]
}

function touchIfOwned(db:D1Database,job:RuleQueueJob) {
  return sql(db,`UPDATE ledger_revision SET revision=revision+1 WHERE id=1 AND ${ownsJob} AND changes()>0`,job.id,job.lease)
}

async function legacyPage(env:Bindings,job:RuleQueueJob,rule:Rule) {
  // A cursor from the old worker has already passed every action for earlier entries.
  const db = env.DB
  const batch = await page(db,rule,job.cursor)
  const last = batch.at(-1)
  if (!last) {
    await progress(db,job,true,job.cursor,job.payload).run()
    return []
  }
  const ids = JSON.stringify(batch.map(({id})=>id))
  const children:string[] = []
  for (const action of actionsFor(rule)) {
    const current = await rows<Entry>(db,`SELECT e.* FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
      WHERE ${ruleTransactions} AND e.id IN (SELECT value FROM json_each(?)) ORDER BY e.id`,ids)
    const entries = current.filter((entry)=>matchesRule(entry,rule))
    if (action.kind==='ai_category'||action.kind==='ai_merchant') {
      const targets = enrichmentIds(env,action.kind,entries)
      if (targets.length) {
        const child = enrichmentJob(db,job,action.id,action.kind,targets)
        await child.statement.run()
        children.push(child.id)
      }
    } else {
      const statements = directStatements(db,job,action,entries)
      if (statements.length) await db.batch([...statements,touchIfOwned(db,job)])
    }
  }
  const updated = await progress(db,job,false,last.id,job.payload).run()
  return updated.meta.changes===1 ? [...children,job.id] : []
}

export async function ruleStep(env:Bindings,job:RuleQueueJob) {
  const db = env.DB
  const current = await findRule(db,job.ref)
  if (!current) {
    await progress(db,job,true,job.cursor,job.payload).run()
    return []
  }
  const payload = JSON.parse(job.payload??'{}') as Partial<Execution> & Partial<Rule>
  if (payload.version!==1 && job.cursor) return legacyPage(env,job,payload.rule??(payload.action?payload as Rule:current))

  const execution:Execution = payload.version===1 && payload.rule && payload.actionIndex!==undefined
    ? {version:1,rule:payload.rule,actionIndex:payload.actionIndex,enrichmentIds:payload.enrichmentIds}
    : {version:1,rule:current,actionIndex:0}
  if (payload.version!==1) {
    const saved = await sql(db,"UPDATE jobs SET payload=? WHERE id=? AND state='running' AND lease=?",
      JSON.stringify(execution),job.id,job.lease).run()
    if (!saved.meta.changes) return []
  }
  const actions = actionsFor(execution.rule)
  const action = actions[execution.actionIndex]
  if (!action) {
    await progress(db,job,true,job.cursor,JSON.stringify(execution)).run()
    return []
  }
  const batch = await page(db,execution.rule,job.cursor)
  const matched = batch.filter((entry)=>matchesRule(entry,execution.rule))
  const advance = batch.length<batchSize
  const next:Execution = {...execution,actionIndex:execution.actionIndex+Number(advance),enrichmentIds:undefined}
  const cursor = advance?'':batch[batch.length-1].id
  const done = next.actionIndex>=actions.length
  const deliveries:string[] = []
  const statements:D1PreparedStatement[] = []
  if (action.kind==='ai_category'||action.kind==='ai_merchant') {
    const targets = [...(execution.enrichmentIds??[]),...enrichmentIds(env,action.kind,matched)]
    const queued = advance?targets.length:targets.length - targets.length%batchSize
    for (let offset=0; offset<queued; offset+=batchSize) {
      const child = enrichmentJob(db,job,action.id,action.kind,targets.slice(offset,offset+batchSize),offset)
      statements.push(child.statement)
      deliveries.push(child.id)
    }
    if (queued<targets.length) next.enrichmentIds = targets.slice(queued)
  } else {
    statements.push(...directStatements(db,job,action,matched))
    if (statements.length) statements.push(touchIfOwned(db,job))
  }
  const updated = await db.batch([...statements,progress(db,job,done,cursor,JSON.stringify(next))])
  if (!updated.at(-1)?.meta.changes) return []
  if (!done) deliveries.push(job.id)
  return deliveries
}
