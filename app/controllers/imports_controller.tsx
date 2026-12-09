import { Hono } from 'hono'
import { familyTimeZone, rows } from '../models/application_record'
import { form, jsonObject, redirect, render } from './application_controller'
import {
  appendDraft, createDraft, getImport, importConfigured, importUploadComplete, importValues, inspectImportRows,
  revertImport, submitImport,
} from '../jobs/application_job'
import type { Environment } from '../../config/worker_types'
import { importMappingSteps } from '../models/import/mapping'
import { ReadyImport } from '../views/imports/_ready'
import { ImportHistory, type ImportHistoryRow } from '../views/imports/index'
import { ImportStatus } from '../views/imports/status'
import { discardImport } from '../models/import/lifecycle'

export const importRoutes = new Hono<Environment>()

importRoutes.get('/imports', async (c) => {
  const db = c.env.DB
  const [records,timeZone] = await Promise.all([
    rows<ImportHistoryRow>(db, `SELECT i.*,a.name AS account_name FROM imports i LEFT JOIN accounts a ON a.id=i.account_id AND a.family_id=i.family_id
      WHERE i.family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY i.created_at DESC,i.id DESC`),
    familyTimeZone(db),
  ])
  return render(c,'Imports',<ImportHistory records={records} timeZone={timeZone} />)
})
importRoutes.post('/imports/drafts', async (c) => {
  const id = await createDraft(c.env.DB, c.get('user').id, await jsonObject(c))
  return c.json({ id }, 201)
})
importRoutes.post('/imports/:id/rows', async (c) => {
  await appendDraft(c.env.DB, c.req.param('id'), await jsonObject(c))
  return c.json({ ok: true })
})
importRoutes.get('/imports/:id/status', async (c) => {
  const record = await getImport(c.env.DB, c.req.param('id'))
  return c.json({ active: ['processing', 'reverting'].includes(record.status) })
})
importRoutes.get('/imports/:id', async (c) => {
  const id=c.req.param('id')
  const record=await getImport(c.env.DB,id)
  const path='/imports/'+id
  if(record.status==='draft') {
    const mapping=JSON.parse(record.mapping)
    if (!importUploadComplete(record,mapping)) return redirect(c,path+'/upload','Please finalize your file upload.')
    if (!importConfigured(record,mapping)) return redirect(c,path+'/configuration')
    const validation = await inspectImportRows(c.env.DB,record,1,true)
    if (validation.invalidCount) return redirect(c,path+'/clean?view=errors','Fix invalid rows before confirming the import.')
    const steps = importMappingSteps(record,await importValues(c.env.DB,record),mapping.__resources ?? {})
    const incomplete = steps.findIndex((step)=>step.rows.some((row)=>!row.valid))
    if (incomplete !== -1) return redirect(c,`${path}/confirm?step=${incomplete+1}`,'Please finalize your mappings before proceeding.')
    return render(c,'Confirm your import data',<ReadyImport record={record} steps={steps} />)
  }
  return render(c,record.filename,<ImportStatus record={record} />)
})
importRoutes.post('/imports/:id/publish', async (c) => {
  await submitImport(c.env,c.req.param('id'),c.req.raw.body ? await form(c) : {})
  return redirect(c,'/imports/'+c.req.param('id'),'Your import has started in the background.')
})
importRoutes.put('/imports/:id/revert', async (c) => {
  await revertImport(c.env, c.req.param('id'))
  return redirect(c,'/imports','Import is reverting in the background.')
})
importRoutes.delete('/imports/:id', async (c) => {
  const record=await getImport(c.env.DB,c.req.param('id'))
  await discardImport(c.env.DB,record)
  return redirect(c,'/imports','Your import has been deleted.')
})

