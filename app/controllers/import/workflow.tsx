import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'
import { NewImport, sources } from '../../views/imports/new'
import { form, redirect, render } from '../application_controller'
import { createImport, fieldsByKind, getImport, importUploadComplete, type ImportRow } from '../../jobs/application_job'
import { first, InputError } from '../../models/application_record'
import { applyImportTemplate, suggestedImportTemplate } from '../../models/import/template'

export const importWorkflow = new Hono<Environment>()

importWorkflow.get('/imports/new',async(c)=>{
  const db = c.env.DB
  const family = '(SELECT family_id FROM family_preferences WHERE id=1)'
  const [pending,account] = await Promise.all([
    first<ImportRow>(db,`SELECT * FROM imports WHERE family_id=${family} AND status='draft' ORDER BY created_at DESC,id DESC LIMIT 1`),
    first(db,`SELECT id FROM visible_accounts WHERE family_id=${family} LIMIT 1`),
  ])
  return render(c,'New import',<NewImport type={c.req.query('type')} accountId={c.req.query('account_id')} pending={pending}
    hasAccounts={Boolean(account)} />,200,{frame:'modal'})
})
importWorkflow.post('/imports', async (c) => {
  const data = await form(c)
  const type = data['import[type]'] ?? c.req.query('import[type]')
  const source = sources.find((candidate) => candidate.id === type)
  if (!source) throw new InputError('Invalid import type.')
  const accountId = data['import[account_id]'] ?? c.req.query('import[account_id]')
  const id = await createImport(c.env.DB,c.get('user').id,source.kind,accountId)
  return redirect(c,`/imports/${id}/upload`)
})

importWorkflow.on(['PUT','POST'],'/imports/:id/apply_template',async(c)=>{
  const db = c.env.DB
  const id = c.req.param('id')
  const record = await getImport(db,id)
  if (record.status !== 'draft') throw new InputError('This import is not a draft.',409)
  if (!importUploadComplete(record)) return redirect(c,`/imports/${id}/upload`,'Please finalize your file upload.')
  const data = c.req.raw.body ? await form(c) : {}
  const selection = data.template_id ?? data['import[template_id]']
  if (selection !== undefined && typeof selection !== 'string') throw new InputError('Select a valid import template.')
  const template = await suggestedImportTemplate(db,record,selection || undefined)
  if (!template) return redirect(c,`/imports/${id}/configuration`,'No template found, please manually configure your import.')
  await applyImportTemplate(db,record,template,fieldsByKind[record.kind])
  return redirect(c,`/imports/${id}/configuration`,'Template applied.')
})
