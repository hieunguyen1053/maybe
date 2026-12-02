import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'
import { getImport, importConfigured, inspectImportRows } from '../../jobs/application_job'
import { pageParams } from '../../models/application_record'
import { CleanImport, CleanStatus, importCleanStatusFrame } from '../../views/import/cleans/show'
import { redirect, render } from '../application_controller'

export const importCleanRoutes = new Hono<Environment>()

importCleanRoutes.get('/imports/:id/clean', async (c) => {
  const id = c.req.param('id')
  const record = await getImport(c.env.DB,id)
  if (!importConfigured(record))
    return redirect(c,`/imports/${id}/configuration`,'Please configure your import before cleaning rows.')
  const { page, perPage } = pageParams(c.req.query(),10)
  const errorsOnly = c.req.query('view') === 'errors'
  const validation = await inspectImportRows(c.env.DB,record,page,errorsOnly,perPage)
  const params = new URLSearchParams({ per_page:String(perPage), view:errorsOnly ? 'errors' : 'all' })
  const path = `/imports/${id}/clean`
  if (c.req.header('Turbo-Frame') === importCleanStatusFrame) {
    c.header('Cache-Control','no-store')
    return c.html(<CleanStatus id={id} path={path} params={params} invalidCount={validation.invalidCount} />)
  }
  return render(c,'Clean import',<CleanImport record={record} path={path} params={params} validation={validation} />)
})
