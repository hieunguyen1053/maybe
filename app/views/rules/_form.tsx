import { Buttonish, Dialog, Icon } from '../../components/DS/buttonish'
import { currencyStep } from '../../../lib/money'
import type { Category, Merchant, Tag } from '../../models/ledger'
import { actionsFor, groupsFor, type Rule } from '../../models/rule'
import { actionTypes, conditionTypes } from '../../models/rule/editor_params'
import { Notice } from '../layouts/application'
import { RuleActionRow, type ActionExecutor } from '../rule/actions/_action'
import { RuleConditionRow, type ConditionFilter } from '../rule/conditions/_condition'
import { RuleConditionGroup } from '../rule/conditions/_condition_group'

export type RuleChoices = {categories:Category[];merchants:Merchant[];assignedMerchants:Merchant[];tags:Tag[]}
export const actionLabels = {
  category:'Set transaction category',merchant:'Set transaction merchant',tag:'Set transaction tags',rename:'Set transaction name',
  ai_category:'Auto-categorize transactions with AI ($$)',ai_merchant:'Auto-detect merchants with AI ($$)',
}

export function RuleEditor({rule,saved,values,ai,currency,error}: {rule:Rule;saved?:Rule;values:RuleChoices;ai:boolean;currency:string;error?:string}) {
  const groups = groupsFor(rule)
  const actions = actionsFor(rule)
  const persisted = new Set(saved ? [...groupsFor(saved).flatMap((group)=>[group.id,...group.conditions.map(({id})=>id)]),
    ...actionsFor(saved).map(({id})=>id)] : [])
  const options = (items:{id:string;name:string}[])=>items.map(({id,name})=>[name,id] as const)
  const step = currencyStep(currency)
  const filters:ConditionFilter[] = [
    {key:conditionTypes.name,label:'Transaction name',type:'text',operators:[['Contains','like'],['Equal to','=']],number_step:step},
    {key:conditionTypes.amount,label:'Transaction amount',type:'number',operators:[['Greater than','>'],['Greater or equal to','>='],
      ['Less than','<'],['Less than or equal to','<='],['Is equal to','=']],number_step:step},
    {key:conditionTypes.merchant,label:'Transaction merchant',type:'select',operators:[['Equal to','=']],options:options(values.assignedMerchants),number_step:step},
  ]
  const executors:ActionExecutor[] = [
    {key:actionTypes.category,label:actionLabels.category,type:'select',options:options(values.categories)},
    {key:actionTypes.tag,label:actionLabels.tag,type:'select',options:options(values.tags)},
    {key:actionTypes.merchant,label:actionLabels.merchant,type:'select',options:options(values.merchants)},
    {key:actionTypes.rename,label:actionLabels.rename,type:'text'},
  ]
  if (ai || actions.some(({kind})=>kind==='ai_category')) executors.push({key:actionTypes.ai_category,label:actionLabels.ai_category,type:'function'})
  if (ai || actions.some(({kind})=>kind==='ai_merchant')) executors.push({key:actionTypes.ai_merchant,label:actionLabels.ai_merchant,type:'function'})
  const conditionPrefix = 'rule[conditions_attributes]'
  const actionPrefix = 'rule[actions_attributes]'
  const title = saved?`Edit transaction rule${saved.name?` "${saved.name}"`:''}`:'New transaction rule'
  const date = rule.effective_date==='1900-01-01'?null:rule.effective_date

  return <><a href="/rules">Back to rules</a><Dialog title={title}>
    <form method="post" action={saved?`/rules/${saved.id}`:'/rules'} data-controller="rules" data-turbo-frame="modal" class="space-y-6">
      {saved && <input type="hidden" name="_method" value="patch" />}
      <input type="hidden" name="rule[resource_type]" value="transaction" />
      <Notice message={error} error />

      <section class="space-y-4">
        <span class="flex items-center gap-1 text-secondary"><Icon name="tag" size="sm" /><span class="text-sm font-medium text-primary">Rule name (optional)</span></span>
        <div class="ml-6"><input name="rule[name]" aria-label="Rule name" placeholder="Enter a name for this rule"
          class="form-field__input" value={rule.name??''} /></div>
      </section>

      <section class="space-y-4">
        <h3 class="text-sm font-medium text-primary">IF</h3>
        <template data-rules-target="conditionTemplate"><RuleConditionRow prefix={`${conditionPrefix}[IDX_PLACEHOLDER]`} filters={filters} /></template>
        <template data-rules-target="conditionGroupTemplate"><RuleConditionGroup prefix={`${conditionPrefix}[IDX_PLACEHOLDER]`}
          filters={filters} persisted={persisted} /></template>
        <div class="ml-6 space-y-4">
          <ul class="space-y-3" data-rules-target="conditionsList">{groups.map((group,index)=>group.compound
            ? <RuleConditionGroup prefix={`${conditionPrefix}[${index}]`} group={group} filters={filters} persisted={persisted} />
            : <RuleConditionRow prefix={`${conditionPrefix}[${index}]`} condition={{...group.conditions[0],id:group.id}}
              filters={filters} persisted={persisted.has(group.id)} />)}</ul>
          <div class="flex flex-wrap gap-2">
            <Buttonish icon="plus" variant="ghost" action="rules#addCondition">Add condition</Buttonish>
            <Buttonish icon="copy-plus" variant="ghost" action="rules#addConditionGroup">Add condition group</Buttonish>
          </div>
        </div>
      </section>

      <section class="space-y-4">
        <h3 class="text-sm font-medium text-primary">THEN</h3>
        <template data-rules-target="actionTemplate"><RuleActionRow prefix={`${actionPrefix}[IDX_PLACEHOLDER]`} executors={executors} /></template>
        <div class="ml-6 space-y-4">
          <ul class="space-y-3" data-rules-target="actionsList">{actions.map((action,index)=><RuleActionRow prefix={`${actionPrefix}[${index}]`}
            action={action} persisted={persisted.has(action.id)} executors={executors} />)}</ul>
          <Buttonish icon="plus" variant="ghost" action="rules#addAction">Add action</Buttonish>
        </div>
      </section>

      <section class="space-y-4">
        <h3 class="text-sm font-medium text-primary">FOR</h3>
        <div class="ml-6 space-y-3 text-sm">
          <label class="flex items-center gap-2"><input type="radio" name="rule[effective_date_enabled]" value="0" checked={!date}
            data-action="rules#clearEffectiveDate" />All past and future transactions</label>
          <div class="flex items-center gap-2"><label class="flex items-center gap-2"><input type="radio" name="rule[effective_date_enabled]"
            value="1" checked={Boolean(date)} />Starting from</label>
            <input type="date" name="rule[effective_date]" aria-label="Effective date" value={date??''} class="w-auto"
              data-rules-target="effectiveDateInput" data-action="change->rules#enableEffectiveDate" /></div>
        </div>
      </section>
      <Buttonish type="submit" classes="w-full justify-center">{saved?'Update Rule':'Create Rule'}</Buttonish>
    </form>
  </Dialog></>
}
