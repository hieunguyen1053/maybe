import { Icon } from '../../../components/DS/buttonish'
import type { RuleCondition } from '../../../models/rule'
import { conditionTypes } from '../../../models/rule/editor_params'
import { RuleSelect, type RuleChoice } from '../_fields'

export type ConditionFilter = {key:string;label:string;type:string;operators:ReadonlyArray<RuleChoice>;options?:ReadonlyArray<RuleChoice>;number_step:number}

export function RuleConditionRow({prefix,condition,filters,persisted=false,showPrefix=true}: {
  prefix:string;condition?:RuleCondition;filters:ConditionFilter[];persisted?:boolean;showPrefix?:boolean
}) {
  const filter = filters.find(({key})=>condition && key===conditionTypes[condition.field])??filters[0]
  const operator = condition?.operator==='contains'?'like':condition?.operator
  const options = operator==='!=' ? [...filter.operators,['Not equal to','!='] as const] : filter.operators
  const value = condition?.value??''
  return <li data-controller="rule--conditions" data-rule--conditions-condition-filters-value={JSON.stringify(filters)} class="flex items-center gap-3">
    {persisted && <input type="hidden" name={`${prefix}[id]`} value={condition?.id} />}
    {showPrefix && <div class="pl-2" data-condition-prefix><span class="font-medium uppercase text-xs">and</span></div>}
    <div class="grow flex gap-2 items-center h-full">
      <input type="hidden" name={`${prefix}[_destroy]`} value="0" data-rule--conditions-target="destroyField" />
      <div class="w-2/5 shrink-0">
        <RuleSelect name={`${prefix}[condition_type]`} label="Condition" options={filters.map(({label,key})=>[label,key])} value={filter.key}
          attributes={{'data-action':'change->rule--conditions#handleConditionTypeChange'}} />
      </div>
      <div class="w-fit min-w-36">
        <RuleSelect name={`${prefix}[operator]`} label="Operator" options={options} value={operator}
          attributes={{'data-rule--conditions-target':'operatorSelect'}} />
      </div>
      <div data-rule--conditions-target="filterValue" class="grow">
        {filter.type==='select' ? <RuleSelect name={`${prefix}[value]`} label="Condition value" options={filter.options??[]} value={condition?.value} />
          : <input name={`${prefix}[value]`} aria-label="Condition value" class="form-field__input" value={value}
            type={filter.type==='number'?'number':'text'} step={filter.type==='number'?'0.01':undefined}
            placeholder={filter.type==='number'?'10':'Enter a value'} />}
      </div>
    </div>
    <button type="button" aria-label="Remove condition" class="p-2 rounded-md hover:bg-surface-hover"
      data-action="rule--conditions#remove" data-rule--conditions-destroy-param={String(persisted)}><Icon name="trash-2" size="sm" /></button>
  </li>
}
