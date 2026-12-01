import { first, InputError, optional, required, date, sql } from './application_record'
import { decimal, Money } from '../../lib/money'
import type { Entry } from './ledger'

export type RuleCondition =
  | { field: 'name'; operator: '=' | '!=' | 'contains' | 'not_contains' | 'starts_with' | 'ends_with'; value: string }
  | { field: 'amount'; operator: '=' | '!=' | '>' | '>=' | '<' | '<='; value: string }
  | { field: 'merchant'; operator: '=' | '!='; value: string }
export type RuleGroup = { operator: 'and' | 'or'; conditions: RuleCondition[] }
export type RuleAction = { kind: 'category' | 'merchant' | 'tag' | 'rename' | 'ai_category' | 'ai_merchant'; value: string | null }
export type Rule = { id: string; name: string; active: number; conditions: string; action: string; effective_date: string }
type Input = Record<string, unknown>

export const actionKinds: RuleAction['kind'][] = ['category', 'merchant', 'tag', 'rename', 'ai_category', 'ai_merchant']

function checkCondition(row: Input): RuleCondition {
  const name = required(row.field, 'Condition type')
  const op = required(row.operator, 'Operator')
  const value = required(row.value, 'Value')
  if (name === 'name' && ['=', '!=', 'contains', 'not_contains', 'starts_with', 'ends_with'].includes(op))
    return { field: name, operator: op as Extract<RuleCondition, { field: 'name' }>['operator'], value }
  if (name === 'amount' && ['=', '!=', '>', '>=', '<', '<='].includes(op))
    return { field: name, operator: op as Extract<RuleCondition, { field: 'amount' }>['operator'], value: decimal(value).toFixed() }
  if (name === 'merchant' && (op === '=' || op === '!=')) return { field: name, operator: op, value }
  throw new InputError('Invalid rule condition')
}

export function groupsFor(rule: Rule) {
  const saved = JSON.parse(rule.conditions)
  if (Array.isArray(saved)) return saved as RuleGroup[]
  const legacy: RuleCondition[] = []
  if (saved.contains) legacy.push({ field: 'name', operator: 'contains', value: saved.contains })
  if (saved.min) legacy.push({ field: 'amount', operator: '>=', value: saved.min })
  if (saved.max) legacy.push({ field: 'amount', operator: '<=', value: saved.max })
  if (saved.merchant) legacy.push({ field: 'merchant', operator: '=', value: saved.merchant })
  return legacy.length ? [{ operator: 'and', conditions: legacy }] satisfies RuleGroup[] : []
}

export function actionsFor(rule: Rule) {
  const saved = JSON.parse(rule.action)
  return (Array.isArray(saved) ? saved : [saved]) as RuleAction[]
}

export function matchesRule(entry: Pick<Entry, 'name' | 'amount' | 'merchant_id' | 'date'>, rule: Rule) {
  if (entry.date < rule.effective_date) return false
  function applies(condition: RuleCondition) {
    if (condition.field === 'merchant') return condition.operator === '=' ? entry.merchant_id === condition.value : entry.merchant_id !== condition.value
    if (condition.field === 'amount') {
      const value = new Money(entry.amount).abs()
      return { '=': () => value.eq(condition.value), '!=': () => !value.eq(condition.value),
        '>': () => value.gt(condition.value), '>=': () => value.gte(condition.value),
        '<': () => value.lt(condition.value), '<=': () => value.lte(condition.value) }[condition.operator]()
    }
    const name = entry.name.toLowerCase()
    const value = condition.value.toLowerCase()
    return { '=': () => name === value, '!=': () => name !== value, contains: () => name.includes(value),
      not_contains: () => !name.includes(value), starts_with: () => name.startsWith(value), ends_with: () => name.endsWith(value) }[condition.operator]()
  }
  return groupsFor(rule).every((group) => group.operator === 'or' ? group.conditions.some(applies) : group.conditions.every(applies))
}

export async function hasCategoryRule(db:D1Database,categoryId:string) {
  return Boolean(await first(db,`SELECT r.id FROM rules r JOIN json_each(r.action) a
    WHERE json_extract(a.value,'$.value')=?
      AND json_extract(a.value,'$.kind') IN ('category','set_transaction_category') LIMIT 1`,categoryId))
}

export async function saveRule(db: D1Database, data: Input, id?: string) {
  const name = required(data.name, 'Rule name')
  const effectiveDate = data.effective_date ? date(data.effective_date) : '1900-01-01'
  const groups: RuleGroup[] = []
  const actions: RuleAction[] = []
  for (let group = 0; group < 4; group++) {
    const conditions = []
    for (let row = 0; row < 4; row++) {
      const key = `condition_${group}_${row}_`
      if (data[key + 'field']) conditions.push(checkCondition({
        field: data[key + 'field'], operator: data[key + 'operator'], value: data[key + 'value'],
      }))
    }
    if (conditions.length) groups.push({ operator: data[`group_${group}_operator`] === 'or' ? 'or' : 'and', conditions })
  }
  const legacy = { id: '', name, active: 1, effective_date: effectiveDate, conditions: JSON.stringify({
    contains: optional(data.contains, 'Transaction name'), min: data.min || null, max: data.max || null, merchant: data.merchant_id || null,
  }), action: '{}' }
  const conditions = groups.length ? groups : groupsFor(legacy)
  for (let index = 0; index < 6; index++) {
    const input = data['action_kind_' + index] ?? (index === 0 ? data.action_kind : undefined)
    if (!input) continue
    const kind = required(input, 'Action') as RuleAction['kind']
    if (!actionKinds.includes(kind) || actions.some((action) => action.kind === kind)) throw new InputError('Actions must be valid and unique')
    const raw = data['action_value_' + index + '_' + kind] ?? data['action_value_' + index] ?? (index === 0 ? data.action_value : undefined)
    const value = kind.startsWith('ai_') ? null : required(raw, 'Action value')
    const table = { category: 'categories', merchant: 'merchants', tag: 'tags' }[kind as 'category' | 'merchant' | 'tag']
    if (table && !await first(db, 'SELECT id FROM ' + table + ' WHERE id=?', value)) throw new InputError('Choose an existing action value')
    actions.push({ kind, value })
  }
  if (!actions.length) throw new InputError('Every rule must have at least 1 action')
  const key = id ?? crypto.randomUUID()
  await sql(db, `INSERT INTO rules(id,name,conditions,action,active,effective_date) VALUES (?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,conditions=excluded.conditions,action=excluded.action,active=excluded.active,effective_date=excluded.effective_date`,
    key, name, JSON.stringify(conditions), JSON.stringify(actions), data.active === '0' ? 0 : 1, effectiveDate).run()
  return key
}
