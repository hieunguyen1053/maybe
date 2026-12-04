import { Buttonish, Icon } from '../../../components/DS/buttonish'
import type { RuleGroup } from '../../../models/rule'
import { RuleSelect } from '../_fields'
import { RuleConditionRow, type ConditionFilter } from './_condition'

export function RuleConditionGroup({prefix,group,filters,persisted}: {
  prefix:string;group?:RuleGroup;filters:ConditionFilter[];persisted:Set<string>
}) {
  const saved = Boolean(group && persisted.has(group.id))
  const childPrefix = `${prefix}[sub_conditions_attributes]`
  return <li data-controller="rule--conditions" class="border border-secondary rounded-md p-4 space-y-3">
    {saved && <input type="hidden" name={`${prefix}[id]`} value={group?.id} />}
    <input type="hidden" name={`${prefix}[condition_type]`} value="compound" />
    <input type="hidden" name={`${prefix}[_destroy]`} value="0" data-rule--conditions-target="destroyField" />
    <div class="flex items-center justify-between gap-2">
      <div class="flex items-center gap-2">
        <div class="pl-2" data-condition-prefix><span class="font-medium uppercase text-xs">and</span></div>
        <p class="text-sm text-secondary">match</p>
        <div class="w-fit"><RuleSelect name={`${prefix}[operator]`} label="Condition group operator"
          options={[[ 'all','and' ],[ 'any','or' ]]} value={group?.operator??'and'} /></div>
        <p class="text-sm text-secondary">of the following conditions</p>
      </div>
      <button type="button" aria-label="Remove condition group" class="p-2 rounded-md hover:bg-surface-hover"
        data-action="rule--conditions#remove" data-rule--conditions-destroy-param={String(saved)}><Icon name="trash-2" size="sm" /></button>
    </div>
    <template data-rule--conditions-target="subConditionTemplate">
      <RuleConditionRow prefix={`${childPrefix}[IDX_CHILD_PLACEHOLDER]`} filters={filters} showPrefix={false} />
    </template>
    <ul data-rule--conditions-target="subConditionsList" class="space-y-3">
      {group?.conditions.map((condition,index)=><RuleConditionRow prefix={`${childPrefix}[${index}]`} filters={filters}
        condition={condition} persisted={persisted.has(condition.id)} showPrefix={false} />)}
    </ul>
    <Buttonish icon="plus" variant="ghost" action="rule--conditions#addSubCondition">Add condition</Buttonish>
  </li>
}
