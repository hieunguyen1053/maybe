import { Hono } from 'hono'
import Papa from 'papaparse'
import type { Environment } from '../../../config/worker_types'
import { getImport, setImportFile, templateForKind } from '../../jobs/application_job'
import { rows, InputError } from '../../models/application_record'
import type { Account } from '../../models/ledger'
import { UploadImport } from '../../views/import/uploads/show'
import { jsonObject, redirect, render, type AppContext } from '../application_controller'

export const importUploadRoutes = new Hono<Environment>()

async function uploadPage(c: AppContext, id: string, error?: string, pasted?: string, selected?: { tab:string; separator:string; accountId:string|null }) {
  const db = c.env.DB
  const record = await getImport(db,id)
  const accounts = await rows<Pick<Account,'id'|'name'>>(db,`SELECT id,name FROM visible_accounts WHERE family_id=?
    AND status IN ('active','draft') ORDER BY name COLLATE NOCASE`,record.family_id)
  const separator = selected?.separator ?? JSON.parse(record.mapping).__upload?.separator ?? ','
  return render(c,'Upload CSV',<UploadImport record={selected ? {...record,account_id:selected.accountId} : record} accounts={accounts}
    separator={separator} tab={selected?.tab ?? c.req.query('tab') ?? 'csv-upload'} error={error} pasted={pasted} />,error ? 422 : 200)
}

importUploadRoutes.get('/imports/:id/upload/sample_csv',async(c)=>{
  const record = await getImport(c.env.DB,c.req.param('id'))
  const template = templateForKind[record.kind]
  const kind = record.kind === 'mint' ? 'mint' : record.kind.slice(0,-1)
  let body = template
  if (record.account_id && (record.kind==='transactions'||record.kind==='trades')) {
    const data = Papa.parse<string[]>(template.trim()).data
    const column = data[0].indexOf('account')
    if (column !== -1) body = Papa.unparse(data.map((row)=>row.filter((_,index)=>index!==column))) + '\r\n'
  }
  return c.body(body,200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':`attachment; filename="${kind}_sample.csv"`})
})

importUploadRoutes.get('/imports/:id/upload',(c)=>uploadPage(c,c.req.param('id')))

importUploadRoutes.on(['PATCH','PUT','POST'],'/imports/:id/upload',async(c)=>{
  const id = c.req.param('id')
  if (c.req.header('content-type')?.includes('application/json')) {
    const uploadId = await setImportFile(c.env.DB,id,await jsonObject(c))
    return c.json({ok:true,uploadId})
  }
  const data = await c.req.formData()
  const file = data.get('import[csv_file]')
  const hasFile = file instanceof File && file.size > 0
  const text = hasFile ? await file.text() : String(data.get('import[raw_file_str]') ?? '')
  const separator = String(data.get('import[col_sep]') ?? data.get('col_sep') ?? ',')
  const accountId = data.get('import[account_id]')
  const tab = String(data.get('tab') ?? (hasFile ? 'csv-upload' : 'csv-paste'))
  const selected = { tab, separator, accountId:typeof accountId === 'string' ? accountId || null : (await getImport(c.env.DB,id)).account_id }
  if (separator !== ',' && separator !== ';') return uploadPage(c,id,'Select a valid CSV separator.',hasFile ? undefined : text,selected)
  const result = Papa.parse<string[]>(text.trim(),{delimiter:separator})
  const [headers,...lines] = result.data
  if (result.errors.length || !headers?.length || !lines.length)
    return uploadPage(c,id,'Must be valid CSV with headers and at least one row of data',hasFile ? undefined : text,selected)
  try {
    await setImportFile(c.env.DB,id,{headers,filename:hasFile ? file.name : 'import.csv',separator,accountId:selected.accountId},
      lines.map((row)=>row.map((value)=>value.trim())))
  } catch (error) {
    if (!(error instanceof InputError) || error.status !== 422) throw error
    return uploadPage(c,id,error.message,hasFile ? undefined : text,selected)
  }
  return redirect(c,`/imports/${id}/configuration?template_hint=true`,'CSV uploaded successfully.')
})
