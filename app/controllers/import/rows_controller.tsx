import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'
import { getImport, inspectImportRow, setDraftRow } from '../../jobs/application_job'
import { ImportRowForm } from '../../views/import/rows/_form'
import { form, redirect } from '../application_controller'

export const importRowRoutes = new Hono<Environment>()

importRowRoutes.get('/imports/:id/rows/:position', async (c) => {
  const record = await getImport(c.env.DB,c.req.param('id'))
  const row = await inspectImportRow(c.env.DB,record,Number(c.req.param('position')))
  c.header('Cache-Control','no-store')
  return c.html(<ImportRowForm record={record} row={row} />)
})

importRowRoutes.on(['PATCH','PUT','POST'], '/imports/:id/rows/:position', async (c) => {
  const id = c.req.param('id')
  const data = await form(c,400_000)
  await setDraftRow(c.env.DB,id,Number(c.req.param('position')),data)
  return redirect(c,Object.keys(data).some((name) => name.startsWith('cell_')) ? `/imports/${id}/clean` : c.req.path)
})
