import { Buttonish, Icon } from '../../../components/DS/buttonish'
import type { ImportRow, ImportValidationPage } from '../../../jobs/application_job'
import { importColumnKeys } from '../../../models/import/row'
import { mappingFields } from '../../../models/import/mapping'
import { ImportRowForm, importFieldLabel } from '../rows/_form'
import { importNavigation } from '../../imports/_nav'
import { Pagination } from '../../shared/_pagination'

export const importCleanStatusFrame = 'import_clean_status'

export function CleanStatus({ id, path, params, invalidCount }: { id: string; path: string; params: URLSearchParams; invalidCount: number }) {
  const errorView = params.get('view') === 'errors'
  const viewPath = (view: string) => {
    const query = new URLSearchParams(params)
    query.set('view',view)
    return `${path}?${query}`
  }
  return <turbo-frame id={importCleanStatusFrame} data-import-clean-target="status">
    <div class="bg-container border border-tertiary rounded-lg p-3 flex flex-wrap items-center justify-between gap-2" role="status">
      {invalidCount === 0 ? <>
        <p class="flex gap-2 items-center text-success text-sm"><Icon name="plus-circle" size="sm" color="current" />Your data has been cleaned.</p>
        <Buttonish href={`/imports/${id}/confirm`} frame="_top">Next step</Buttonish>
      </> : <>
        <p class="flex gap-2 items-center text-destructive text-sm"><Icon name="triangle-alert" size="sm" color="current" />
          {invalidCount} {invalidCount === 1 ? 'row has' : 'rows have'} errors. Edit them before continuing.</p>
        <nav class="flex gap-2 rounded-lg bg-container-inset p-1 text-sm" aria-label="Imported rows">
          <a class={`rounded-lg px-3 py-2 ${errorView ? '' : 'bg-container'}`} href={viewPath('all')} data-turbo-frame="_top">All rows</a>
          <a class={`rounded-lg px-3 py-2 ${errorView ? 'bg-container' : ''}`} href={viewPath('errors')} data-turbo-frame="_top">Error rows</a>
        </nav>
      </>}
    </div>
  </turbo-frame>
}

export function CleanImport({ record, path, params, validation }: { record: ImportRow; path: string; params: URLSearchParams; validation: ImportValidationPage }) {
  const fields = importColumnKeys(record.kind,record.account_id)
  return <>{importNavigation(record.id,'clean',mappingFields(record).length>0)}
    <div class="mx-auto max-w-5xl space-y-4 pb-12" data-controller="import-clean" data-action="turbo:frame-load->import-clean#refreshStatus"
      data-import-clean-url-value={`${path}?${params}`}>
      <div class="mx-auto max-w-[400px] text-center space-y-2 mb-4">
        <h2 class="text-3xl text-primary font-medium">Clean your data</h2>
        <p class="text-secondary text-sm">Edit the highlighted cells and review your data before importing.</p>
      </div>
      <CleanStatus id={record.id} path={path} params={params} invalidCount={validation.invalidCount} />
      <div class="overflow-auto rounded-xl bg-container-inset p-1">
        <div class="grid py-3 uppercase text-xs font-medium text-secondary" style={`grid-template-columns:repeat(${fields.length},minmax(150px,1fr))`}>
          {fields.map((key) => <div class="px-3">{importFieldLabel(key)}</div>)}
        </div>
        <div class="rounded-xl bg-container shadow-border-xs divide-y divide-alpha-black-200 theme-dark:divide-alpha-white-200">
          {validation.rows.length ? validation.rows.map((row) => <ImportRowForm record={record} row={row} />)
            : <p class="text-sm text-secondary p-4">{params.get('view') === 'errors' ? 'No rows with errors.' : 'No rows to review.'}</p>}
        </div>
      </div>
      <div class="mx-auto max-w-2xl rounded-lg bg-container shadow-border-xs p-3">
        <Pagination info={{ page:validation.page, per_page:validation.perPage, total_pages:validation.totalPages }} path={path} params={params} />
      </div>
    </div>
  </>
}
