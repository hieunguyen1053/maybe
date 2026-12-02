import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { first, InputError, rows, sql } from '../models/application_record'
import { form, redirect, render } from './application_controller'
import { actionsFor, groupsFor, matchesRule, saveRule, type Rule, type RuleAction } from '../models/rule'
import { assignedMerchants, choices, type Category, type Merchant, type Tag } from '../models/ledger'
import { Empty, Field, Heading, itemOptions, Panel, PostButton, resourceDeletionConfirm, Select } from '../views/layouts/application'
import { runRule } from '../jobs/application_job'
import { Buttonish, Dialog } from '../components/DS/buttonish'
import { Menu } from '../components/DS/menu'

export const ruleRoutes = new Hono<Environment>()

const actionLabels = {
  category: 'Set transaction category', merchant: 'Set transaction merchant', tag: 'Set transaction tags', rename: 'Set transaction name',
  ai_category: 'Auto-categorize transactions with AI ($$)', ai_merchant: 'Auto-detect merchants with AI ($$)',
}

type RuleChoices = { categories: Category[]; merchants: Merchant[]; assignedMerchants: Merchant[]; tags: Tag[] }

function actionValueLabel(action: RuleAction, values: RuleChoices) {
  if (action.kind === 'category') return values.categories.find((item) => item.id === action.value)?.name ?? ''
  if (action.kind === 'merchant') return values.merchants.find((item) => item.id === action.value)?.name ?? ''
  if (action.kind === 'tag') return values.tags.find((item) => item.id === action.value)?.name ?? ''
  return ''
}

function conditionText(condition: ReturnType<typeof groupsFor>[number]['conditions'][number], values: RuleChoices) {
  const field = condition.field === 'name' ? 'Transaction name' : condition.field === 'amount' ? 'Transaction amount' : 'Transaction merchant'
  const operator = condition.field === 'name' && condition.operator === 'contains' ? 'like' : condition.operator
  const value = condition.field === 'merchant' ? values.assignedMerchants.find((item) => item.id === condition.value)?.name ?? '' : condition.value
  return `${field} ${operator} ${value}`
}

function actionText(action: RuleAction, values: RuleChoices) {
  const label = actionLabels[action.kind]
  const value = actionValueLabel(action, values)
  const hasOptions = ['category', 'merchant', 'tag'].includes(action.kind)
  return action.value && hasOptions && value ? `${label} to ${value}` : label
}

function ruleDateLabel(value: string) {
  const [year, month, day] = value.split('-').map(Number)
  const monthName = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][month - 1]
  return `${monthName} ${day}, ${year}`
}

ruleRoutes.get('/rules/new',async(c)=>{
  const [baseValues, assigned] = await Promise.all([choices(c.env.DB), assignedMerchants(c.env.DB)])
  const values: RuleChoices = { ...baseValues, assignedMerchants: assigned }
  const requested=c.req.query('action_type')
  const initialKind:Record<string,RuleAction['kind']>={set_transaction_category:'category',set_transaction_merchant:'merchant',set_transaction_tags:'tag',set_transaction_name:'rename'}
  const kind=requested ? initialKind[requested] : undefined
  const initialValue=c.req.query('action_value')
  const draft:Rule={id:'',name:'',active:1,conditions:'[]',effective_date:'1900-01-01',
    action:JSON.stringify(kind?[{kind,value:kind==='rename'?null:initialValue??null}]:[])}
  return render(c,'New rule',<Dialog title="New rule">
    <form method="post" action="/rules" data-turbo-frame="_top" class="grid gap-3">
      <RuleFields rule={draft} values={values} ai={Boolean(c.env.OPENAI_API_KEY)} />
      <Buttonish type="submit">Save rule</Buttonish>
    </form>
  </Dialog>,200,{frame:'modal'})
})

function RuleFields({ rule, values, ai }: { rule?: Rule; values: RuleChoices; ai: boolean }) {
  const groups = rule ? groupsFor(rule) : []
  const actions = rule ? actionsFor(rule) : []
  const actionOptions = Object.entries(actionLabels).filter(([kind]) => ai || !kind.startsWith('ai_') || actions.some((action) => action.kind === kind))
    .map(([value, label]) => ({ value, label }))
  const operatorOptions={
    name:[{value:'contains',label:'contains'},{value:'=',label:'is'}],
    amount:[{value:'>',label:'greater than'},{value:'>=',label:'at least'},{value:'<',label:'less than'},
      {value:'<=',label:'at most'},{value:'=',label:'is equal to'}],
    merchant:[{value:'=',label:'is'}],
  }
  const allOperators=[...operatorOptions.name,...operatorOptions.amount,...operatorOptions.merchant]
  return <>
    <Field name="name" label="Name" value={rule?.name} required />
    <Field name="effective_date" label="Effective date" type="date" value={rule?.effective_date === '1900-01-01' ? '' : rule?.effective_date} />
    <div class="sm:col-span-2"><h3>Conditions</h3><div class="mt-2 grid gap-2">
      {Array.from({ length: 4 }, (_, g) => <details class="rounded-lg border border-secondary p-3" open={g === 0 || Boolean(groups[g])}>
        <summary class="cursor-pointer text-sm">Condition group {g + 1}</summary>
        <div class="mt-2 space-y-2"><Select label="Match" name={`group_${g}_operator`} selected={groups[g]?.operator ?? 'and'}
          options={[{ value: 'and', label: 'All conditions (AND)' }, { value: 'or', label: 'Any condition (OR)' }]} />
          {Array.from({ length: 4 }, (_, index) => {
            const condition = groups[g]?.conditions[index]
            const input = `condition_${g}_${index}_`
            const isMerchant=condition?.field==='merchant'
            return <div class="grid gap-2 sm:grid-cols-3" data-controller="rule-condition"
              data-rule-condition-operator-options-value={JSON.stringify(operatorOptions)} data-action="change->rule-condition#sync">
              <Select label="Condition" name={input + 'field'} placeholder="(none)" selected={condition?.field}
                data-rule-condition-target="field"
                options={[{ value: 'name', label: 'Transaction name' }, { value: 'amount', label: 'Amount' }, { value: 'merchant', label: 'Merchant' }]} />
              <Select label="Operator" name={input + 'operator'} selected={condition?.operator} options={allOperators} data-rule-condition-target="operator" />
              <div data-rule-condition-target="textValue" hidden={isMerchant}>
                <Field label="Value" name={input + 'value'} value={!isMerchant?condition?.value:undefined}
                  type={condition?.field==='amount'?'number':'text'} step={condition?.field==='amount'?'any':undefined}
                  data-rule-condition-target="textInput" disabled={isMerchant} />
              </div>
              <div data-rule-condition-target="merchantValue" hidden={!isMerchant}>
                <Select label="Value" name={input + 'value'} options={itemOptions(values.assignedMerchants)} placeholder="Select a merchant"
                  selected={isMerchant?condition?.value:undefined} required={isMerchant} disabled={!isMerchant}
                  data-rule-condition-target="merchantSelect" />
              </div>
            </div>
          })}
        </div>
      </details>)}
    </div></div>
    <div class="sm:col-span-2"><h3>Actions</h3><div class="mt-2 grid gap-2">
      {Array.from({ length: 6 }, (_, index) => {
        const action = actions[index]
        return <details class="rounded-lg border border-secondary p-3" open={index === 0 || Boolean(action)}>
          <summary class="cursor-pointer text-sm">Action {index + 1}</summary>
          <div data-controller="rule-action" data-action="change->rule-action#sync" class="mt-2 grid gap-3">
            <Select name={'action_kind_' + index} label="Action" options={actionOptions} placeholder="(none)" selected={action?.kind} />
            <div data-rule-for="category" hidden><Select name={`action_value_${index}_category`} label="Category" placeholder="Select a Category" options={itemOptions(values.categories)} selected={action?.value} required /></div>
            <div data-rule-for="merchant" hidden><Select name={`action_value_${index}_merchant`} label="Merchant" placeholder="Select a Merchant" options={itemOptions(values.merchants)} selected={action?.value} required /></div>
            <div data-rule-for="tag" hidden><Select name={`action_value_${index}_tag`} label="Tag" placeholder="Select a Tag" options={itemOptions(values.tags)} selected={action?.value} required /></div>
            <div data-rule-for="rename" hidden><Field name={`action_value_${index}_rename`} label="New name" value={action?.kind === 'rename' ? action.value ?? undefined : undefined} required /></div>
          </div>
        </details>
      })}
    </div></div>
    <Select name="active" label="Status" options={[{ value: '1', label: 'Active' }, { value: '0', label: 'Paused' }]} selected={String(rule?.active ?? 1)} />
  </>
}

ruleRoutes.get('/rules', async (c) => {
  const sortBy = c.req.query('sort_by') === 'updated_at' ? 'updated_at' : 'name'
  const direction = c.req.query('direction') === 'desc' ? 'DESC' : 'ASC'
  const [rules, jobs, baseValues, assigned] = await Promise.all([
    rows<Rule>(c.env.DB, `SELECT * FROM rules ORDER BY ${sortBy} ${direction}`),
    rows<{ ref: string; state: string; error: string | null }>(c.env.DB, "SELECT ref,state,error FROM jobs WHERE kind='rule' ORDER BY created_at DESC LIMIT 25"),
    choices(c.env.DB),
    assignedMerchants(c.env.DB),
  ])
  const values: RuleChoices = { ...baseValues, assignedMerchants: assigned }
  return render(c, 'Rules', <>
    <Heading title="Rules">
      {rules.length > 0 && <Menu items={[{ text: 'Delete all rules', href: '/rules/destroy_all', icon: 'trash-2',
        method: 'delete', confirm: resourceDeletionConfirm('all rules', true) }]} />}
      <Buttonish href="/rules/new?resource_type=transaction" frame="modal" variant="primary" icon="plus">New rule</Buttonish>
    </Heading>
    <Panel>{rules.length ? <>
      <div class="flex flex-wrap items-center justify-between gap-3 border-b border-tertiary px-2 pb-3 text-xs uppercase">
        <div class="flex items-center gap-1.5 font-medium text-secondary"><span>Rules</span><span class="text-subdued">·</span><span>{rules.length}</span></div>
        <div class="flex items-center gap-2"><span class="text-secondary">Sort by:</span>
          <form action="/rules" method="get" data-controller="auto-submit-form" class="flex items-center">
            <select name="sort_by" class="min-w-[120px] bg-transparent rounded border-none cursor-pointer text-primary uppercase text-xs w-auto"
              data-auto-submit-form-target="auto" data-autosubmit-trigger-event="change">
              <option value="name" selected={sortBy === 'name'}>Name</option>
              <option value="updated_at" selected={sortBy === 'updated_at'}>Updated At</option>
            </select>
            <input type="hidden" name="direction" value={c.req.query('direction') === 'desc' ? 'desc' : 'asc'} />
          </form>
          <Buttonish href={`/rules?sort_by=${sortBy}&direction=${direction === 'ASC' ? 'desc' : 'asc'}`} variant="icon" icon="arrow-up-down" label="Toggle sort direction" />
        </div>
      </div>
      <ul class="divide-y divide-gray-200">{rules.map((rule) => {
      const job = jobs.find((item) => item.ref === rule.id)
      const conditions = groupsFor(rule)
      const actions = actionsFor(rule)
      const firstCondition = conditions[0]?.conditions[0]
      const firstAction = actions[0]
      return <li class="py-3">
        <div class={`flex flex-wrap items-center justify-between gap-3 ${rule.active === 1 ? 'text-primary' : 'text-secondary'}`}>
          <div class="space-y-1.5 text-sm">
            <h3 class="font-medium text-md">{rule.name}</h3>
            {firstCondition && <div class="flex items-center gap-2 mt-1">
              <span class="w-16 shrink-0 font-mono text-xs text-secondary">IF</span>
              <p class="m-0 flex flex-wrap items-center gap-1.5"><span class="rounded-full border border-secondary px-2 py-1">{conditionText(firstCondition, values)}</span>
                {conditions.length > 1 && <span>and {conditions.length - 1} more {conditions.length - 1 === 1 ? 'condition' : 'conditions'}</span>}</p>
            </div>}
            {firstAction && <div class="flex items-center gap-2 mt-1">
              <span class="w-16 shrink-0 font-mono text-xs text-secondary">THEN</span>
              <p class="m-0 flex flex-wrap items-center gap-1.5"><span class="rounded-full border border-secondary px-2 py-1">{actionText(firstAction, values)}</span>
                {actions.length > 1 && <span>and {actions.length - 1} more {actions.length - 1 === 1 ? 'action' : 'actions'}</span>}</p>
            </div>}
            <div class="flex items-center gap-2 mt-1">
              <span class="w-16 shrink-0 font-mono text-xs text-secondary">FOR</span>
              <p class="m-0 flex flex-wrap items-center gap-1.5"><span class="rounded-full border border-secondary px-2 py-1">
                {rule.effective_date === '1900-01-01' ? 'All past and future transactions' : `Transactions on or after ${ruleDateLabel(rule.effective_date)}`}
              </span></p>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <form method="post" action={`/rules/${rule.id}`} data-controller="auto-submit-form" class="flex items-center gap-2">
              <input type="hidden" name="active" value="0" />
              <label class="flex items-center gap-2 text-sm"><input type="checkbox" name="active" value="1" checked={rule.active === 1}
                data-auto-submit-form-target="auto" />Active</label>
            </form>
            <Menu label={`Actions for ${rule.name}`} items={[
              { text: 'Edit', href: `/rules/${rule.id}/edit`, icon: 'pencil', frame: 'modal' },
              { text: 'Re-apply rule', href: `/rules/${rule.id}/confirm`, icon: 'refresh-cw', frame: 'modal' },
              { text: 'Delete', href: `/rules/${rule.id}`, icon: 'trash-2', method: 'delete', confirm: resourceDeletionConfirm('rule') },
            ]} />
          </div>
        </div>
        {job && <p class="mt-2 text-xs text-secondary"
          data-controller={['running', 'pending'].includes(job.state) ? 'refresh-page' : undefined}
          data-refresh-page-url-value={`/rules/${rule.id}/status`}>
          {job.state === 'complete' ? 'Applied.' : job.state === 'failed' ? job.error : 'Waiting to apply.'}</p>}
      </li>
      })}</ul>
    </> : <Empty>No rules yet.</Empty>}</Panel>
  </>)
})
ruleRoutes.post('/rules', async (c) => { const id = await saveRule(c.env.DB, await form(c)); return redirect(c, '/rules/' + id + '/confirm') })
ruleRoutes.get('/rules/:id/edit', async (c) => {
  const id = c.req.param('id')
  const [rule, baseValues, assigned] = await Promise.all([
    first<Rule>(c.env.DB, 'SELECT * FROM rules WHERE id=?', id), choices(c.env.DB), assignedMerchants(c.env.DB),
  ])
  if (!rule) return c.notFound()
  const values: RuleChoices = { ...baseValues, assignedMerchants: assigned }
  return render(c, 'Edit rule', <Dialog title="Edit rule">
    <form method="post" action={`/rules/${id}`} data-turbo-frame="_top" class="grid gap-3">
      <RuleFields rule={rule} values={values} ai={Boolean(c.env.OPENAI_API_KEY)} />
      <Buttonish type="submit">Save changes</Buttonish>
    </form>
  </Dialog>, 200, { frame: 'modal' })
})
ruleRoutes.on(['PUT', 'PATCH', 'POST'], '/rules/:id', async (c) => {
  const data = await form(c)
  const keys = Object.keys(data).filter((key) => key !== '_method')
  if (keys.length === 1 && keys[0] === 'active') {
    const submitted = data.active
    const value = Array.isArray(submitted) ? submitted.at(-1) : submitted
    if (value !== '0' && value !== '1') throw new InputError('Invalid rule status')
    await sql(c.env.DB, 'UPDATE rules SET active=?,updated_at=? WHERE id=?', Number(value), new Date().toISOString(), c.req.param('id')).run()
    return redirect(c, '/rules', 'Rule updated')
  }
  await saveRule(c.env.DB, data, c.req.param('id'))
  return redirect(c, '/rules', 'Rule updated')
})
ruleRoutes.get('/rules/:id/confirm', async (c) => {
  const rule = await first<Rule>(c.env.DB, 'SELECT * FROM rules WHERE id=?', c.req.param('id'))
  if (!rule) return c.notFound()
  const entries = await rows<import('../models/ledger').Entry>(c.env.DB,
    "SELECT * FROM ledger WHERE kind IN ('transaction','transfer') AND date>=? ORDER BY id", rule.effective_date)
  const count = entries.filter((entry) => matchesRule(entry, rule)).length
  return render(c, 'Confirm changes', <Dialog title={rule.name}>
    <p class="text-secondary text-sm mb-4">You are about to apply this rule to <span class="text-primary font-medium">{count} transactions</span> that meet the specified rule criteria.</p>
    <form action={'/rules/' + rule.id + '/apply'} method="post" data-turbo-frame="_top">
      <Buttonish type="submit" classes="w-full justify-center">Confirm changes</Buttonish>
    </form>
  </Dialog>, 200, { frame: 'modal' })
})
ruleRoutes.post('/rules/:id/apply', async (c) => {
  const id=c.req.param('id')
  await sql(c.env.DB, 'UPDATE rules SET active=1,updated_at=? WHERE id=?', new Date().toISOString(), id).run()
  await runRule(c.env, id, true)
  return redirect(c, '/rules', 'Transaction rule activated')
})
ruleRoutes.get('/rules/:id/status', async (c) => {
  const active = await first(c.env.DB, "SELECT id FROM jobs WHERE kind='rule' AND ref=? AND state IN ('pending','running') LIMIT 1", c.req.param('id'))
  return c.json({ active: Boolean(active) })
})
ruleRoutes.delete('/rules/:id', async (c) => {
  await sql(c.env.DB, 'DELETE FROM rules WHERE id=?', c.req.param('id')).run()
  return redirect(c, '/rules', 'Rule deleted')
})
ruleRoutes.delete('/rules/destroy_all', async (c) => {
  await sql(c.env.DB, 'DELETE FROM rules').run()
  return redirect(c, '/rules', 'All rules deleted')
})

