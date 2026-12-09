import type { ImportMappingStep } from '../../../models/import/mapping'
import { newResourceChoice } from '../../../models/import/mapping'

export function ImportMappingForm({ id, step, row, disabled }: {
  id: string; step: ImportMappingStep; row: ImportMappingStep['rows'][number]; disabled: boolean
}) {
  const selected = !row.valid ? '' : row.value === '__new__' ? newResourceChoice : row.value
  return <turbo-frame id={`import_mapping_${row.id}`}>
    <form method="post" action={`/imports/${id}/mappings/${row.id}`} class="grid grid-cols-3 gap-3 items-center px-4 py-3 text-sm" data-controller="auto-submit-form">
      <input type="hidden" name="_method" value="patch" />
      <input type="hidden" name="import_mapping[type]" value={step.type} />
      <input type="hidden" name="import_mapping[key]" value={row.key} />
      {step.mappable && <input type="hidden" name="import_mapping[mappable_type]" value={step.mappable} />}
      <span class="break-words">{row.key || '(unassigned)'}</span>
      <select class={`form-field__input ${row.valid ? '' : 'border-destructive'}`} name={step.mappable ? 'import_mapping[mappable_id]' : 'import_mapping[value]'}
        aria-label={`${step.label} for ${row.key || 'unassigned rows'}`} required={step.required} disabled={disabled}
        data-auto-submit-form-target="auto" data-autosubmit-trigger-event="change">
        <option value="" selected={selected===''}>{step.required ? 'Select an option' : 'Leave unassigned'}</option>
        {row.canCreate && <option value={newResourceChoice} selected={selected===newResourceChoice}>Add as new {step.label.toLowerCase()}</option>}
        {step.options.map(({value,label}) => <option value={value} selected={value===selected}>{label}</option>)}
      </select>
      <span class="justify-self-end">{row.count}</span>
    </form>
  </turbo-frame>
}
