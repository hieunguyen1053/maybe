import type { Child } from 'hono/jsx'
import { Buttonish, Icon, type IconName } from '../../components/DS/buttonish'
import type { ImportRow } from '../../jobs/application_job'
import { Notice, PostButton } from '../layouts/application'
import { importNavigation } from './_nav'
import { mappingFields } from '../../models/import/mapping'

export function ImportStatus({ record }: { record:ImportRow }) {
  const path = `/imports/${record.id}`
  const body = (title:string, description:string, icon:IconName, content:Child) => <>
    {importNavigation(record.id,'confirm',mappingFields(record).length>0)}
    <section class="mx-auto flex min-h-[60vh] max-w-sm flex-col items-center justify-center gap-5 text-center">
      <span class="flex h-9 w-9 items-center justify-center rounded-full bg-container-inset"><Icon name={icon} /></span>
      <div class="space-y-2"><h1 class="text-3xl font-medium text-primary">{title}</h1><p class="text-sm text-secondary">{description}</p></div>
      <div class="w-full space-y-2">{content}</div>
    </section>
  </>
  if (record.status==='complete') return body('Import successful','Your imported data has been successfully added to the app and is now ready for use.',
    'check',<Buttonish href="/" classes="w-full justify-center">Back to dashboard</Buttonish>)
  if (record.status==='failed' && record.failure_kind==='revert') return body('Reverting import failed','Review the error and try again.',
    'triangle-alert',<><Notice error message={record.error ?? undefined} /><a class="button w-full" href={`${path}/revert`} data-turbo-method="put">Try again</a></>)
  if (record.status==='failed') return body('Import failed','Check your CSV and the required fields before trying again.',
    'triangle-alert',<><Notice error message={record.error ?? undefined} /><Buttonish href={`${path}/clean`} variant="outline" classes="w-full justify-center">Review data</Buttonish>
      <PostButton action={`${path}/publish`}>Try again</PostButton></>)
  return body(record.status==='reverting' ? 'Import is reverting' : 'Import in progress',
    'Check the import status or continue using the app.', 'refresh-cw', <>
      <p data-controller="refresh-page" data-refresh-page-url-value={`${path}/status`} class="text-sm text-secondary">
        {record.status==='processing' ? `${record.processed} / ${record.row_count} rows` : null}</p>
      <Buttonish href={path} classes="w-full justify-center">Check status</Buttonish>
      <Buttonish href="/" variant="secondary" classes="w-full justify-center">Back to dashboard</Buttonish>
    </>)
}
