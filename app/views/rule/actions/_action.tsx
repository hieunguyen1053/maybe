import { Icon } from '../../../components/DS/buttonish'
import type { RuleAction } from '../../../models/rule'
import { actionTypes } from '../../../models/rule/editor_params'
import { RuleSelect, type RuleChoice } from '../_fields'

export type ActionExecutor = {key:string;label:string;type:'select'|'text'|'function';options?:ReadonlyArray<RuleChoice>}

export function RuleActionRow({prefix,action,executors,persisted=false}: {
  prefix:string;action?:RuleAction;executors:ActionExecutor[];persisted?:boolean
}) {
  const executor = executors.find(({key})=>action && key===actionTypes[action.kind])??executors[0]
  const valueName = `${prefix}[value]`
  const to = <span class="font-medium text-xs uppercase">to</span>
  return <li data-controller="rule--actions" data-rule--actions-action-executors-value={JSON.stringify(executors)} class="flex items-center gap-2">
    {persisted && <input type="hidden" name={`${prefix}[id]`} value={action?.id} />}
    <input type="hidden" name={`${prefix}[_destroy]`} value="0" data-rule--actions-target="destroyField" />
    <div class="min-w-0 grow grid gap-2 sm:grid-cols-2">
      <RuleSelect name={`${prefix}[action_type]`} label="Action" options={executors.map(({label,key})=>[label,key])} value={executor.key}
        attributes={{'data-action':'change->rule--actions#handleActionTypeChange'}} />
      <div class={`min-w-0 flex items-center gap-2 ${executor.type==='function'?'hidden':''}`} data-rule--actions-target="actionValue">
        {executor.type==='text'?<>{to}<input name={valueName} aria-label="Action value" class="form-field__input" value={action?.value??''} placeholder="Enter a value" /></>:
          executor.type==='select'?<>{to}<RuleSelect name={valueName} label="Action value" options={executor.options??[]} value={action?.value} /></>:null}
      </div>
    </div>
    <button type="button" aria-label="Remove action" class="p-2 rounded-md hover:bg-surface-hover"
      data-action="rule--actions#remove" data-rule--actions-destroy-param={String(persisted)}><Icon name="trash-2" size="sm" /></button>
    <template data-rule--actions-target="selectTemplate">{to}<RuleSelect name={valueName} label="Action value" options={[]} /></template>
    <template data-rule--actions-target="textTemplate">{to}<input name={valueName} aria-label="Action value" class="form-field__input" placeholder="Enter a value" /></template>
  </li>
}
