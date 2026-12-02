import { Hono } from 'hono'
import { rows, sql } from '../models/application_record'
import { form, jsonObject, redirect, render } from './application_controller'
import {
  appendDraft, createDraft, getImport, importKinds, mandatory,
  revertImport, setDraftRow, submitImport, type ImportRow,
} from '../jobs/application_job'
import type { Environment } from '../../config/worker_types'
import { Empty, Panel, PostButton } from '../views/layouts/application'
import { Buttonish } from '../components/DS/buttonish'

export const importRoutes = new Hono<Environment>()

const importStatuses = { draft: 'Pending', processing: 'Importing', complete: 'Complete', reverting: 'Reverting', failed: 'Failed', revert_failed: 'Revert failed' }
function displayImportStatus(record:Pick<ImportRow,'status'|'failure_kind'>) {
  return record.status==='failed'&&record.failure_kind==='revert'?'revert_failed':record.status
}
importRoutes.get('/imports', async (c) => {
  const records = await rows<ImportRow>(c.env.DB, 'SELECT * FROM imports ORDER BY created_at DESC LIMIT 50')
  return render(c, 'Imports', <>
    <header class="flex justify-between items-center text-primary font-medium"><h1 class="text-xl">Imports</h1>
      <Buttonish href="/imports/new" icon="plus" frame="modal">Import</Buttonish></header>
    {records.length ? <ul class="bg-container shadow-border-xs rounded-xl divide-y divide-tertiary px-4">{records.map((record) =>
      <li class="flex flex-wrap justify-between gap-2 py-3 text-sm"><div><a class="link" href={`/imports/${record.id}`}>{record.filename}</a>
        <p class="mt-1 text-xs text-secondary">{importKinds[record.kind]} · {record.row_count} rows</p></div><div class="flex items-center gap-3">
        <span>{importStatuses[displayImportStatus(record)]}</span><details class="relative"><summary aria-label="Import actions" class="button-secondary list-none cursor-pointer">•••</summary>
          <div class="absolute right-0 z-20 w-40 rounded-xl bg-container shadow-border-xs p-1">
            {['complete','revert_failed'].includes(displayImportStatus(record))
              ? <a class="block rounded-lg px-3 py-2 text-sm hover:bg-container-hover" href={`/imports/${record.id}/revert`}
                  data-turbo-method="put" data-turbo-confirm="Revert this import?">Revert</a>
              : <a class="block rounded-lg px-3 py-2 text-sm text-red-600 hover:bg-container-hover" href={`/imports/${record.id}`}
                  data-turbo-method="delete" data-turbo-confirm="Delete this import?">Delete</a>}
          </div>
        </details></div></li>
    )}</ul> : <Panel><Empty>No imports yet.</Empty></Panel>}
  </>)
})
importRoutes.post('/imports/drafts', async (c) => {
  const id = await createDraft(c.env.DB, c.get('user').id, await jsonObject(c))
  return c.json({ id }, 201)
})
importRoutes.post('/imports/:id/rows', async (c) => {
  await appendDraft(c.env.DB, c.req.param('id'), await jsonObject(c))
  return c.json({ ok: true })
})
importRoutes.on(['PATCH','PUT','POST'], '/imports/:id/rows/:position', async (c) => {
  await setDraftRow(c.env.DB, c.req.param('id'), Number(c.req.param('position')), await form(c))
  return redirect(c, '/imports/' + c.req.param('id') + '/clean')
})
importRoutes.get('/imports/:id/status', async (c) => {
  const record = await getImport(c.env.DB, c.req.param('id'))
  return c.json({ active: ['processing', 'reverting'].includes(record.status) })
})
function ImportStatusPage({title,description,children}:{title:string;description:string;children?:import('hono/jsx').Child}) {
  return <div class="mx-auto flex min-h-[70vh] max-w-lg flex-col items-center justify-center space-y-5 text-center">
    <div class="space-y-2"><h1 class="text-3xl font-medium text-primary">{title}</h1><p class="text-sm text-secondary">{description}</p></div>
    <div class="flex w-full flex-col gap-2">{children}</div>
  </div>
}

importRoutes.get('/imports/:id', async (c) => {
  const id=c.req.param('id')
  const record=await getImport(c.env.DB,id)
  if(record.status==='draft') {
    const mapping=JSON.parse(record.mapping) as Record<string,unknown>
    const configured=mandatory[record.kind].every((field)=>typeof mapping[field]==='number')
    return redirect(c,'/imports/'+id+'/'+(configured?'confirm':'configuration'))
  }
  const status=displayImportStatus(record)
  const path='/imports/'+id
  if(status==='complete') return render(c,record.filename,<ImportStatusPage title="Import successful"
    description="Your imported data has been successfully added to the app and is now ready for use.">
      <Buttonish href="/">Back to dashboard</Buttonish>
    </ImportStatusPage>)
  if(status==='failed') return render(c,record.filename,<ImportStatusPage title="Import failed"
    description="Check the file format and required fields, then try again.">
      <PostButton action={path+'/publish'}>Try again</PostButton>
    </ImportStatusPage>)
  if(status==='revert_failed') return render(c,record.filename,<ImportStatusPage title="Reverting import failed"
    description="Please try again or contact support.">
      <a class="button" href={path+'/revert'} data-turbo-method="put">Try again</a>
    </ImportStatusPage>)
  const title=record.status==='reverting'?'Import is reverting':'Import in progress'
  return render(c,record.filename,<ImportStatusPage title={title}
    description="Your import is in progress. Check status again or continue using the app.">
      <p data-controller="refresh-page" data-refresh-page-url-value={path+'/status'} class="text-sm text-secondary">{record.processed} / {record.row_count} rows</p>
      <Buttonish href={path} variant="outline">Check status</Buttonish>
      <Buttonish href="/" variant="ghost">Back to dashboard</Buttonish>
    </ImportStatusPage>)
})
importRoutes.post('/imports/:id/publish', async (c) => {
  await submitImport(c.env, c.req.param('id'), await form(c))
  return redirect(c, '/imports/' + c.req.param('id'))
})
importRoutes.put('/imports/:id/revert', async (c) => {
  await revertImport(c.env, c.req.param('id'))
  return redirect(c, '/imports/' + c.req.param('id'))
})
importRoutes.delete('/imports/:id', async (c) => {
  const record=await getImport(c.env.DB,c.req.param('id'))
  await sql(c.env.DB,'DELETE FROM imports WHERE id=?',record.id).run()
  return redirect(c,'/imports','Your import has been deleted.')
})

