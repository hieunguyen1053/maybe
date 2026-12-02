import { Icon } from '../../../components/DS/buttonish'
import type { RuleCondition } from '../../../models/rule'
import { conditionTypes } from '../../../models/rule/editor_params'
import { RuleSelect, type RuleChoice } from '../_fields'
import { Money } from '../../../../lib/money'

export type ConditionFilter = {key:string;label:string;type:string;operators:ReadonlyArray<RuleChoice>;options?:ReadonlyArray<RuleChoice>;number_step:number}

export function RuleConditionRow({prefix,condition,filters,persisted=false,showPrefix=true}: {
  prefix:string;condition?:RuleCondition;filters:ConditionFilter[];persisted?:boolean;showPrefix?:boolean
}) {
  const filter = filters.find(({key})=>condition && key===conditionTypes[condition.field])??filters[0]
  const operator = condition?.operator==='contains'?'like':condition?.operator
  const options = operator==='!=' ? [...filter.operators,['Not equal to','!='] as const] : filter.operators
  const value = condition?.value??''
  const numberInput = filter.type==='number' && (!value || (/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value))))
  const step = numberInput && value && !new Money(value).mod(filter.number_step).isZero()
    ? 'any' : filter.number_step
  return <li data-controller="rule--conditions" data-rule--conditions-condition-filters-value={JSON.stringify(filters)} class="flex items-center gap-2">
    {persisted && <input type="hidden" name={`${prefix}[id]`} value={condition?.id} />}
    <input type="hidden" name={`${prefix}[_destroy]`} value="0" data-rule--conditions-target="destroyField" />
    {showPrefix && <span class="font-medium text-xs uppercase" data-condition-prefix>and</span>}
    <div class="min-w-0 grow grid gap-2 sm:grid-cols-[1fr_auto_1fr]">
      <RuleSelect name={`${prefix}[condition_type]`} label="Condition" options={filters.map(({label,key})=>[label,key])} value={filter.key}
        attributes={{'data-action':'change->rule--conditions#handleConditionTypeChange'}} />
      <RuleSelect name={`${prefix}[operator]`} label="Operator" options={options} value={operator}
        attributes={{'data-rule--conditions-target':'operatorSelect'}} />
      <div data-rule--conditions-target="filterValue">
        {filter.type==='select' ? <RuleSelect name={`${prefix}[value]`} label="Condition value" options={filter.options??[]} value={condition?.value} />
          : <input name={`${prefix}[value]`} aria-label="Condition value" class="form-field__input" value={value}
            type={numberInput?'number':'text'} step={numberInput?step:undefined} placeholder={numberInput?'10':'Enter a value'} />}
      </div>
    </div>
    <button type="button" aria-label="Remove condition" class="p-2 rounded-md hover:bg-surface-hover"
      data-action="rule--conditions#remove" data-rule--conditions-destroy-param={String(persisted)}><Icon name="trash-2" size="sm" /></button>
  </li>
}
