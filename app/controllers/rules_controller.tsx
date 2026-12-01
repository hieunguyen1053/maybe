import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { first, rows, sql } from '../models/application_record'
import { form, redirect, render } from './application_controller'
import { actionsFor, groupsFor, matchesRule, saveRule, type Rule, type RuleAction } from '../models/rule'
import { choices, type Category, type Merchant, type Tag } from '../models/ledger'
import { Empty, Field, Heading, itemOptions, Panel, PostButton, Select } from '../views/layouts/application'
import { runRule } from '../jobs/application_job'
import { Buttonish, Dialog } from '../components/DS/buttonish'

export const ruleRoutes = new Hono<Environment>()

const actionLabels = {
  category: 'Set category', merchant: 'Set merchant', tag: 'Set tags', rename: 'Set name',
  ai_category: 'Auto-categorize', ai_merchant: 'Auto-detect merchant',
}

ruleRoutes.get('/rules/new',async(c)=>{
  const values=await choices(c.env.DB)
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

function RuleFields({ rule, values, ai }: { rule?: Rule; values: { categories: Category[]; merchants: Merchant[]; tags: Tag[] }; ai: boolean }) {
  const groups = rule ? groupsFor(rule) : []
  const actions = rule ? actionsFor(rule) : []
  const actionOptions = Object.entries(actionLabels).filter(([kind]) => ai || !kind.startsWith('ai_') || actions.some((action) => action.kind === kind))
    .map(([value, label]) => ({ value, label }))
  const operators = [
    { value: '=', label: 'is' }, { value: '!=', label: 'is not' }, { value: 'contains', label: 'contains' },
    { value: 'not_contains', label: 'does not contain' }, { value: 'starts_with', label: 'starts with' }, { value: 'ends_with', label: 'ends with' },
    { value: '>', label: 'greater than' }, { value: '>=', label: 'at least' }, { value: '<', label: 'less than' }, { value: '<=', label: 'at most' },
  ]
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
            return <div class="grid gap-2 sm:grid-cols-3">
              <Select label="Condition" name={input + 'field'} placeholder="(none)" selected={condition?.field}
                options={[{ value: 'name', label: 'Transaction name' }, { value: 'amount', label: 'Amount' }, { value: 'merchant', label: 'Merchant ID' }]} />
              <Select label="Operator" name={input + 'operator'} selected={condition?.operator} options={operators} />
              <Field label="Value" name={input + 'value'} value={condition?.value} />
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
  const [rules, values, jobs] = await Promise.all([
    rows<Rule>(c.env.DB, 'SELECT * FROM rules ORDER BY name'), choices(c.env.DB),
    rows<{ ref: string; state: string; error: string | null }>(c.env.DB, "SELECT ref,state,error FROM jobs WHERE kind='rule' ORDER BY created_at DESC LIMIT 25"),
  ])
  return render(c, 'Rules', <>
    <Heading title="Rules" />
    <Panel title="New rule"><form method="post" action="/rules" class="grid items-start gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <RuleFields values={values} ai={Boolean(c.env.OPENAI_API_KEY)} /><div><button class="button">Save rule</button></div>
    </form></Panel>
    <Panel title="Rules">{rules.length ? <ul class="divide-y divide-gray-200">{rules.map((rule) => {
      const job = jobs.find((item) => item.ref === rule.id)
      return <li class="py-3">
        <div class="flex flex-wrap items-center justify-between gap-3"><h3>{rule.name}</h3>
          <div class="flex items-center gap-3">{rule.active === 1 && <PostButton action={`/rules/${rule.id}/apply`}>Apply</PostButton>}
            <PostButton action={`/rules/${rule.id}/delete`} danger>Delete</PostButton></div>
        </div>
        {job && <p class="mt-2 text-xs text-secondary"
          data-controller={['running', 'pending'].includes(job.state) ? 'refresh-page' : undefined}
          data-refresh-page-url-value={`/rules/${rule.id}/status`}>
          {job.state === 'complete' ? 'Applied.' : job.state === 'failed' ? job.error : 'Waiting to apply.'}</p>}
        <details class="mt-2"><summary class="link">Edit rule</summary>
          <form method="post" action={`/rules/${rule.id}`} class="mt-3 grid items-start gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <RuleFields rule={rule} values={values} ai={Boolean(c.env.OPENAI_API_KEY)} /><div><button class="button-secondary">Save changes</button></div>
          </form>
        </details>
      </li>
    })}</ul> : <Empty>No rules yet.</Empty>}</Panel>
  </>)
})
ruleRoutes.post('/rules', async (c) => { const id = await saveRule(c.env.DB, await form(c)); return redirect(c, '/rules/' + id + '/confirm') })
ruleRoutes.post('/rules/:id', async (c) => { await saveRule(c.env.DB, await form(c), c.req.param('id')); return redirect(c, '/rules') })
ruleRoutes.get('/rules/:id/confirm', async (c) => {
  const rule = await first<Rule>(c.env.DB, 'SELECT * FROM rules WHERE id=?', c.req.param('id'))
  if (!rule) return c.notFound()
  const entries = await rows<import('../models/ledger').Entry>(c.env.DB,
    "SELECT * FROM ledger WHERE kind='transaction' AND date>=? ORDER BY id", rule.effective_date)
  const count = entries.filter((entry) => matchesRule(entry, rule)).length
  return render(c, 'Confirm changes', <Dialog title={rule.name}>
    <p class="text-secondary text-sm mb-4">You are about to apply this rule to <span class="text-primary font-medium">{count} transactions</span> that meet the specified rule criteria.</p>
    <form action={'/rules/' + rule.id + '/apply/confirm'} method="post" data-turbo-frame="_top">
      <Buttonish type="submit" classes="w-full justify-center">Confirm changes</Buttonish>
    </form>
  </Dialog>, 200, { frame: 'modal' })
})
ruleRoutes.post('/rules/:id/apply', async (c) => {
  const id=c.req.param('id')
  await sql(c.env.DB, 'UPDATE rules SET active=1 WHERE id=?', id).run()
  await runRule(c.env, id, true)
  return redirect(c, '/rules', 'Rule activated')
})
ruleRoutes.post('/rules/:id/apply/confirm', async (c) => {
  await sql(c.env.DB, 'UPDATE rules SET active=1 WHERE id=?', c.req.param('id')).run()
  await runRule(c.env, c.req.param('id'), true)
  return redirect(c, '/rules')
})
ruleRoutes.get('/rules/:id/status', async (c) => {
  const active = await first(c.env.DB, "SELECT id FROM jobs WHERE kind='rule' AND ref=? AND state IN ('pending','running') LIMIT 1", c.req.param('id'))
  return c.json({ active: Boolean(active) })
})
ruleRoutes.post('/rules/:id/delete', async (c) => {
  await sql(c.env.DB, 'DELETE FROM rules WHERE id=?', c.req.param('id')).run()
  return redirect(c, '/rules')
})
ruleRoutes.delete('/rules/destroy_all', async (c) => {
  await sql(c.env.DB, 'DELETE FROM rules').run()
  return redirect(c, '/rules', 'All rules deleted')
})

