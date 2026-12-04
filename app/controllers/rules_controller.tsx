import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { familyCurrency, first, InputError, rows, sql } from '../models/application_record'
import { backPath, form, noticePath, redirect, render, type AppContext } from './application_controller'
import { actionsFor, familyRules, findRule, groupsFor, matchesRule, ruleDraft, ruleTransactions, saveRule, type Rule, type RuleAction } from '../models/rule'
import { assignedMerchants, choices, type Entry } from '../models/ledger'
import { Empty, Heading, Panel, resourceDeletionConfirm } from '../views/layouts/application'
import { actionLabels, RuleEditor, type RuleChoices } from '../views/rules/_form'
import { actionTypes } from '../models/rule/editor_params'
import { runRule } from '../jobs/application_job'
import { Buttonish, Dialog, Icon } from '../components/DS/buttonish'
import { Toggle } from '../components/DS/toggle'
import { Menu } from '../components/DS/menu'

export const ruleRoutes = new Hono<Environment>()

const stream = 'text/vnd.turbo-stream.html'
const streamHeaders = { 'Content-Type':stream + '; charset=UTF-8', Vary:'Accept' }
const emptyRule:Rule = {id:'',name:null,active:0,effective_date:null,conditions:'[]',action:'[]'}

async function editor(c:AppContext,rule:Rule,saved?:Rule,error?:string) {
  const [baseValues,assigned,currency] = await Promise.all([
    choices(c.env.DB),assignedMerchants(c.env.DB),familyCurrency(c.env.DB),
  ])
  return render(c,saved?'Edit rule':'New rule',<RuleEditor rule={rule} saved={saved} error={error} currency={currency}
    values={{...baseValues,assignedMerchants:assigned}} ai={Boolean(c.env.OPENAI_API_KEY)} />,error?422:200,{frame:'modal'})
}

async function invalidEditor(c:AppContext,error:unknown,input:Record<string,unknown>,saved?:Rule) {
  if (!(error instanceof InputError)||error.status!==422||c.req.header('Accept')?.includes('application/json')) throw error
  let draft = saved??emptyRule
  try { draft = ruleDraft(input,saved) } catch { /* Keep the saved rule if the submitted fields are malformed. */ }
  return editor(c,draft,saved,error.message)
}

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
  const type = c.req.query('action_type')
  const value = c.req.query('action_value')
  const fields:Record<string,unknown> = {'rule[resource_type]':c.req.query('resource_type')??'transaction'}
  if (type && (Object.values(actionTypes) as string[]).includes(type)) {
    fields['rule[actions_attributes][0][action_type]'] = type
    fields['rule[actions_attributes][0][value]'] = value
  }
  return editor(c,ruleDraft(fields))
})

ruleRoutes.get('/rules', async (c) => {
  const sortBy = c.req.query('sort_by') === 'updated_at' ? 'updated_at' : 'name'
  const direction = c.req.query('direction') === 'desc' ? 'DESC' : 'ASC'
  const [rules, jobs, baseValues, assigned] = await Promise.all([
    rows<Rule>(c.env.DB, `SELECT * FROM rules WHERE ${familyRules} ORDER BY ${sortBy} ${direction} NULLS ${direction==='ASC'?'LAST':'FIRST'},id`),
    rows<{ ref: string; state: string; error: string | null }>(c.env.DB, `SELECT ref,state,error FROM jobs WHERE kind='rule' AND ref IN (SELECT id FROM rules WHERE ${familyRules}) ORDER BY created_at DESC LIMIT 25`),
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
    <div class="mb-2 flex items-center gap-2 py-4">
      <Icon name="circle-alert" size="sm" />
      <p class="text-sm text-secondary">AI-enabled rule actions will cost money. Be sure to filter as narrowly as possible to avoid unnecessary costs.</p>
    </div>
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
      const firstCondition = conditions.find((group)=>group.conditions.length)?.conditions[0]
      const firstAction = actions[0]
      return <li class="py-3">
        <div class={`flex flex-wrap items-center justify-between gap-3 ${rule.active === 1 ? 'text-primary' : 'text-secondary'}`}>
          <div class="space-y-1.5 text-sm">
            {rule.name && <h3 class="font-medium text-md">{rule.name}</h3>}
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
              {!rule.effective_date || rule.effective_date === '1900-01-01' ? 'All past and future transactions' : `transactions on or after ${ruleDateLabel(rule.effective_date)}`}
              </span></p>
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <form method="post" action={`/rules/${rule.id}`} data-controller="auto-submit-form" class="flex items-center">
              <input type="hidden" name="_method" value="patch" />
              <Toggle id={`rule_${rule.id}_active`} name="rule[active]" label="Active"
                input={{checked:rule.active===1,'data-auto-submit-form-target':'auto'}} />
            </form>
            <Menu label={`Actions for ${rule.name??'unnamed rule'}`} items={[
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
ruleRoutes.post('/rules',async(c)=>{
  const input = await form(c)
  try {
    const id = await saveRule(c.env.DB,input)
    return redirect(c,'/rules/'+id+'/confirm')
  } catch (error) {
    return invalidEditor(c,error,input)
  }
})

ruleRoutes.get('/rules/:id/edit',async(c)=>{
  const rule = await findRule(c.env.DB,c.req.param('id'))
  if (!rule) return c.notFound()
  return editor(c,rule,rule)
})

ruleRoutes.on(['PUT','PATCH','POST'],'/rules/:id',async(c)=>{
  const rule = await findRule(c.env.DB,c.req.param('id'))
  if (!rule) return c.notFound()
  const input = await form(c)
  try {
    const keys = Object.keys(input).filter((key)=>key!=='_method')
    if (keys.length===1 && ['active','rule[active]'].includes(keys[0])) {
      const active = ruleDraft(input,rule).active
      const changed = await sql(c.env.DB,'UPDATE rules SET active=?,updated_at=? WHERE id=? AND '+familyRules,
        active,new Date().toISOString(),rule.id).run()
      if (!changed.meta.changes) return c.notFound()
    } else await saveRule(c.env.DB,input,rule.id)
  } catch (error) {
    return invalidEditor(c,error,input,rule)
  }
  const destination = backPath(c,'/rules')
  if (c.req.header('Accept')?.includes(stream)) {
    return c.html(<turbo-stream action="redirect" target={noticePath(destination,'Rule updated')}><template></template></turbo-stream>,200,streamHeaders)
  }
  return redirect(c,destination,'Rule updated')
})

ruleRoutes.get('/rules/:id/confirm',async(c)=>{
  const db = c.env.DB
  const rule = await findRule(db,c.req.param('id'))
  if (!rule) return c.notFound()
  let count = 0
  let cursor = ''
  for (;;) {
    const entries = await rows<Pick<Entry,'id'|'name'|'amount'|'date'|'merchant_id'>>(db,
      'SELECT e.id,e.name,e.amount,e.date,e.merchant_id FROM ledger e JOIN visible_accounts a ON a.id=e.account_id WHERE '+
      ruleTransactions+' AND (? IS NULL OR e.date>=?) AND e.id>? ORDER BY e.id LIMIT 250',rule.effective_date,rule.effective_date,cursor)
    count += entries.filter((entry)=>matchesRule(entry,rule)).length
    if (entries.length<250) break
    cursor = entries.at(-1)!.id
  }
  const title = rule.name?'Confirm changes to "'+rule.name+'"':'Confirm changes'
  return render(c,title,<Dialog title={title} reloadOnClose={c.req.header('Turbo-Frame')==='modal'}>
    <p class="text-secondary text-sm mb-4">You are about to apply this rule to <span class="text-primary font-medium">{count} transactions</span>{' '}
      that meet the specified rule criteria. Please confirm if you wish to proceed with this change.</p>
    <form action={'/rules/'+rule.id+'/apply'} method="post" data-turbo-frame="_top">
      <Buttonish type="submit" classes="w-full justify-center">Confirm changes</Buttonish>
    </form>
  </Dialog>,200,{frame:'modal'})
})

ruleRoutes.post('/rules/:id/apply',async(c)=>{
  const id = c.req.param('id')
  const result = await sql(c.env.DB,'UPDATE rules SET active=1,updated_at=? WHERE id=? AND '+familyRules,
    new Date().toISOString(),id).run()
  if (!result.meta.changes) return c.notFound()
  await runRule(c.env,id)
  return redirect(c,backPath(c,'/rules'),'Transaction rule activated')
})

ruleRoutes.get('/rules/:id/status',async(c)=>{
  const rule = await findRule(c.env.DB,c.req.param('id'))
  if (!rule) return c.notFound()
  const active = await first(c.env.DB,"SELECT id FROM jobs WHERE kind='rule' AND ref=? AND state IN ('pending','running') LIMIT 1",rule.id)
  return c.json({active:Boolean(active)})
})

ruleRoutes.delete('/rules/destroy_all',async(c)=>{
  await sql(c.env.DB,'DELETE FROM rules WHERE '+familyRules).run()
  return redirect(c,'/rules','All rules deleted')
})

ruleRoutes.delete('/rules/:id',async(c)=>{
  const deleted = await sql(c.env.DB,'DELETE FROM rules WHERE id=? AND '+familyRules,c.req.param('id')).run()
  if (!deleted.meta.changes) return c.notFound()
  return redirect(c,'/rules','Rule deleted')
})
