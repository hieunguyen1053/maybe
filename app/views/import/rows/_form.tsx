import { Icon } from '../../../components/DS/buttonish'
import type { ImportRow, ValidatedImportDraftRow } from '../../../jobs/application_job'
import { importColumnKeys } from '../../../models/import/row'
import { importEditable } from '../../../models/import/lifecycle'

const labels: Record<string,string> = { qty:'Quantity', exchange_operating_mic:'Exchange', entity_type:'Type' }
export function importFieldLabel(key: string) { return labels[key] ?? key[0].toUpperCase() + key.slice(1) }

export function ImportRowForm({ record, row }: { record: ImportRow; row: ValidatedImportDraftRow }) {
  const fields = importColumnKeys(record.kind,record.account_id)
  const path = `/imports/${record.id}/rows/${row.position}`
  return <div data-import-row={row.position} class="grid divide-x divide-alpha-black-200 theme-dark:divide-alpha-white-200"
    style={`grid-template-columns:repeat(${fields.length},minmax(150px,1fr))`}>
    {fields.map((key) => {
      const frame = `${key}_import_row_${row.position}`
      const error = row.fieldErrors[key]
      const fieldProps = {
        class: `form-field__input w-full bg-container px-3 py-2 text-sm focus:z-10 ${error ? 'border-destructive' : 'border-transparent'}`,
        name: `import_row[${key}]`, disabled:!importEditable(record),
        'aria-label':`${importFieldLabel(key)}, row ${row.position}`,
        'aria-invalid':error?'true' as const:undefined,
        'data-auto-submit-form-target':'auto',
        'data-mobile-cell-interaction-target':'field',
        'data-action':'focus->mobile-cell-interaction#highlightCell blur->mobile-cell-interaction#unhighlightCell touchstart->mobile-cell-interaction#handleCellTouch',
      }
      const value = row.values[key] ?? ''
      return <turbo-frame id={frame} data-import-row-cell="true" title={error}>
        <form action={path} method="post" data-controller="auto-submit-form mobile-cell-interaction"
          data-auto-submit-form-trigger-event-value="blur" data-mobile-cell-interaction-error-value={error ?? ''}>
          <input type="hidden" name="_method" value="patch" />
          <div class="relative">
            {key==='notes'
              ? <textarea {...fieldProps} class={fieldProps.class+' block resize-none'} rows={1} wrap="off">{value}</textarea>
              : <input type="text" {...fieldProps} value={value} />}
            {error && <><button type="button" aria-label={error} class="absolute right-2 top-1/2 -translate-y-1/2 text-destructive md:hidden"
              data-action="click->mobile-cell-interaction#toggleErrorMessage" data-mobile-cell-interaction-target="errorIcon">
              <Icon name="triangle-alert" size="sm" color="current" /></button>
              <div role="tooltip" class="absolute z-20 bottom-full left-2 right-2 hidden rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-700 theme-dark:border-red-700 theme-dark:bg-red-900 theme-dark:text-red-100"
                data-mobile-cell-interaction-target="errorTooltip">{error}</div></>}
            <div aria-hidden="true" class="absolute inset-0 bg-primary/5 pointer-events-none opacity-0 transition-opacity" data-mobile-cell-interaction-target="highlight" />
          </div>
        </form>
      </turbo-frame>
    })}
  </div>
}
