import { first, InputError, date, rows, sql } from './application_record'
import { bigDecimalPrefix, Money } from '../../lib/money'
import type { CreationReceipt, Entry } from './ledger'
import { ruleEditorParams } from './rule/editor_params'

export type RuleCondition = { id:string } & (
  | { field: 'name'; operator: '=' | 'contains'; value: string }
  | { field: 'amount'; operator: '=' | '!=' | '>' | '>=' | '<' | '<='; value: string }
  | { field: 'merchant'; operator: '='; value: string })
export type RuleGroup = {id:string;compound:boolean;operator:'and'|'or';conditions:RuleCondition[]}
export type RuleAction = {id:string;kind:'category'|'merchant'|'tag'|'rename'|'ai_category'|'ai_merchant';value:string|null}
export type Rule = {id:string;name:string|null;active:number;conditions:string;action:string;effective_date:string|null;created_at?:string;updated_at?:string}
type Input = Record<string, unknown>

export const familyRules = 'family_id=(SELECT family_id FROM family_preferences WHERE id=1)'
export const ruleTransactions = `e.kind IN ('transaction','transfer') AND a.status IN ('active','draft') AND a.${familyRules}`
export function findRule(db:D1Database,id:string) {
  return first<Rule>(db,'SELECT * FROM rules WHERE id=? AND '+familyRules,id)
}

function checkCondition(condition:RuleCondition) {
  if (!String(condition.value??'').trim()) throw new InputError('Enter a condition value.')
  if (condition.field==='name' && ['=','contains'].includes(condition.operator)) return condition
  if (condition.field==='amount' && ['=','!=','>','>=','<','<='].includes(condition.operator)) return condition
  if (condition.field==='merchant' && condition.operator==='=') return condition
  throw new InputError('Invalid rule condition.')
}

export function groupsFor(rule:Rule):RuleGroup[] {
  const saved = JSON.parse(rule.conditions)
  if (Array.isArray(saved)) return (saved as RuleGroup[]).map((group,index)=>({
    ...group,id:group.id??`legacy-group-${index}`,compound:group.compound??(group.operator==='or'||group.conditions.length!==1),
    conditions:group.conditions.map((condition,i)=>({...condition,id:condition.id??`legacy-condition-${index}-${i}`})),
  }))
  const legacy: RuleCondition[] = []
  if (saved.contains) legacy.push({id:'legacy-name',field:'name',operator:'contains',value:saved.contains})
  if (saved.min) legacy.push({id:'legacy-min',field:'amount',operator:'>=',value:saved.min})
  if (saved.max) legacy.push({id:'legacy-max',field:'amount',operator:'<=',value:saved.max})
  if (saved.merchant) legacy.push({id:'legacy-merchant',field:'merchant',operator:'=',value:saved.merchant})
  return legacy.length ? [{id:'legacy-group-0',compound:legacy.length!==1,operator:'and',conditions:legacy}] : []
}

export function actionsFor(rule:Rule):RuleAction[] {
  const saved = JSON.parse(rule.action)
  return ((Array.isArray(saved)?saved:[saved]) as RuleAction[]).map((action,index)=>({...action,id:action.id??`legacy-action-${index}`}))
}

export function matchesRule(entry: Pick<Entry, 'name' | 'amount' | 'merchant_id' | 'date'>, rule: Rule) {
  if (rule.effective_date && entry.date<rule.effective_date) return false
  function applies(condition: RuleCondition) {
    if (condition.field === 'merchant') return entry.merchant_id === condition.value
    if (condition.field === 'amount') {
      const value = new Money(entry.amount).abs()
      const target = new Money(bigDecimalPrefix(String(condition.value))??0)
      return { '=': () => value.eq(target), '!=': () => !value.eq(target),
        '>': () => value.gt(target), '>=': () => value.gte(target),
        '<': () => value.lt(target), '<=': () => value.lte(target) }[condition.operator]()
    }
    if(condition.operator==='=') return entry.name===condition.value
    return entry.name.toLowerCase().includes(condition.value.toLowerCase())
  }
  return groupsFor(rule).every((group)=>!group.conditions.length ||
    (group.operator==='or'?group.conditions.some(applies):group.conditions.every(applies)))
}

export async function hasCategoryRule(db:D1Database,categoryId:string) {
  return Boolean(await first(db,`SELECT r.id FROM rules r JOIN json_each(CASE json_type(r.action)
    WHEN 'array' THEN r.action ELSE json_array(json(r.action)) END) a
    WHERE r.${familyRules} AND json_extract(a.value,'$.value')=?
      AND json_extract(a.value,'$.kind') IN ('category','set_transaction_category') LIMIT 1`,categoryId))
}

export function ruleDraft(data:Input,existing?:Rule):Rule {
  const params = ruleEditorParams(data,{conditions:existing?groupsFor(existing):[],actions:existing?actionsFor(existing):[]})
  if (params.resourceType!==undefined && params.resourceType!=='transaction') throw new InputError('Invalid rule resource type.')
  const name = params.name===undefined?existing?.name??null:params.name.trim()?params.name:null
  const rawDate = params.effectiveDate===undefined?existing?.effective_date??null:params.effectiveDate.trim()||null
  const effectiveDate = rawDate==='1900-01-01'?null:rawDate
  return {id:existing?.id??'',name,active:params.active??existing?.active??0,effective_date:effectiveDate,
    conditions:JSON.stringify(params.conditions),action:JSON.stringify(params.actions)}
}

export async function saveRule(db:D1Database,data:Input,id?:string,structured?:{conditions?:RuleGroup[];actions?:RuleAction[];receipt?:CreationReceipt}) {
  const existing = id?await findRule(db,id):undefined
  if (id && !existing) throw new InputError('Rule not found.',404)
  const draft = ruleDraft(data,existing??undefined)
  const effectiveDate = draft.effective_date && date(draft.effective_date)
  const conditions = (structured?.conditions??groupsFor(draft)).map((group)=>({...group,conditions:group.conditions.map(checkCondition)}))
  const actions = structured?.actions??actionsFor(draft)
  if (!actions.length) throw new InputError('Every rule must have at least 1 action.')
  if (new Set(actions.map(({kind})=>kind)).size!==actions.length) throw new InputError('Actions must be unique.')
  for (const action of actions) {
    if (action.kind.startsWith('ai_')) {
      action.value = null
      continue
    }
    if (action.kind==='rename') {
      if (!action.value?.trim()) throw new InputError('Enter a transaction name.')
      continue
    }
    const table = {category:'categories',merchant:'merchants',tag:'tags'}[action.kind as 'category'|'merchant'|'tag']
    if (table && !await first(db,`SELECT id FROM ${table} WHERE id=? AND ${familyRules}${table==='merchants'?" AND type='FamilyMerchant'":''}`,action.value))
      throw new InputError('Choose an existing action value.')
  }
  const key = id??crypto.randomUUID()
  const now = new Date().toISOString()
  const write = id
    ? await sql(db,`UPDATE rules SET name=?,conditions=?,action=?,active=?,effective_date=?,updated_at=? WHERE id=? AND ${familyRules}`,
      draft.name,JSON.stringify(conditions),JSON.stringify(actions),draft.active,effectiveDate,now,id)
    : await sql(db,`INSERT INTO rules(id,name,conditions,action,active,effective_date,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`,
      key,draft.name,JSON.stringify(conditions),JSON.stringify(actions),draft.active,effectiveDate,now,now)
  const [result] = await db.batch([write,...(structured?.receipt?[structured.receipt(key)]:[])])
  if (!result.meta.changes) throw new InputError('Rule not found.',404)
  return key
}


export async function previewRule(db:D1Database,rule:Rule) {
  type Candidate = Pick<Entry,'id'|'transaction_id'|'name'|'amount'|'date'|'merchant_id'>
  let count=0
  let cursor=''
  const sample:Candidate[]=[]
  for (;;) {
    const entries=await rows<Candidate>(db,`SELECT e.id,e.transaction_id,e.name,e.amount,e.date,e.merchant_id
      FROM ledger e JOIN visible_accounts a ON a.id=e.account_id WHERE ${ruleTransactions}
      AND (? IS NULL OR e.date>=?) AND e.id>? ORDER BY e.id LIMIT 250`,rule.effective_date,rule.effective_date,cursor)
    for (const entry of entries) {
      if (!matchesRule(entry,rule)) continue
      count++
      if (sample.length<10) sample.push(entry)
    }
    if (entries.length<250) return {count,sample}
    cursor=entries.at(-1)!.id
  }
}
