import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'
import { getImport, importConfigured, importValues, inspectImportRows } from '../../jobs/application_job'
import { importMappingSteps, mappingFields } from '../../models/import/mapping'
import { importEditable } from '../../models/import/lifecycle'
import { MapImport } from '../../views/import/confirms/show'
import { redirect, render } from '../application_controller'

export const importConfirmRoutes = new Hono<Environment>()

importConfirmRoutes.get('/imports/:id/confirm', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const record = await getImport(db,id)
  const path = `/imports/${id}`
  const mapping = JSON.parse(record.mapping)
  if (!importConfigured(record,mapping))
    return redirect(c,path+'/configuration','Please configure your import before confirming.')
  if (!mappingFields(record).length) return redirect(c,path)
  const validation = await inspectImportRows(db,record,1,true)
  if (validation.invalidCount) return redirect(c,path+'/clean?view=errors','Fix invalid rows before confirming the import.')
  const steps = importMappingSteps(record,await importValues(db,record),mapping.__resources ?? {})
  const page = Number(c.req.query('step') ?? 1)
  const index = Number.isInteger(page) && page >= 1 && page <= steps.length ? page-1 : 0
  return render(c,'Map import',<MapImport id={id} steps={steps} index={index} disabled={!importEditable(record)} />)
})
