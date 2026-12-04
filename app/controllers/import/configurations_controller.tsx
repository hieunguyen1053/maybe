import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'
import { configureImport, getImport, importUploadComplete } from '../../jobs/application_job'
import { suggestedImportTemplate } from '../../models/import/template'
import { first, InputError, rows } from '../../models/application_record'
import { importAmountTypeValues } from '../../models/import/configuration'
import { ConfigureImport } from '../../views/import/configurations/show'
import { form, redirect, render } from '../application_controller'

export const importConfigurationRoutes = new Hono<Environment>()

importConfigurationRoutes.get('/imports/:id/configuration',async(c)=>{
  const db = c.env.DB
  const record = await getImport(db,c.req.param('id'))
  if (!importUploadComplete(record)) return redirect(c,`/imports/${record.id}/upload`)
  const offerTemplate = record.status === 'draft' && c.req.query('template_hint') === 'true' && Boolean(await suggestedImportTemplate(db,record))
  const mapping = JSON.parse(record.mapping)
  const loadValues = record.kind === 'transactions' && mapping.__configuration?.amountTypeStrategy === 'custom_column' && typeof mapping.entity_type === 'number'
  const [preferences,sample,inflowValues] = offerTemplate ? [null,[],[]] : await Promise.all([
    first<{date_format:string}>(db,'SELECT date_format FROM family_preferences WHERE id=1'),
    rows<{cells:string}>(db,'SELECT cells FROM import_rows WHERE import_id=? ORDER BY position LIMIT 2',record.id),
    loadValues ? importAmountTypeValues(db,record,mapping.entity_type) : [],
  ])
  return render(c,'Configure import',<ConfigureImport record={record} offerTemplate={offerTemplate} preferences={preferences?.date_format}
    sample={sample.map(({cells})=>JSON.parse(cells))} inflowValues={inflowValues} />)
})

importConfigurationRoutes.get('/imports/:id/configuration/amount_type_values',async(c)=>{
  const db = c.env.DB
  const record = await getImport(db,c.req.param('id'))
  if (record.kind !== 'transactions') throw new InputError('Transaction import not found.',404)
  if (!importUploadComplete(record)) throw new InputError('Finish uploading the CSV before configuring the import.',409)
  const column = c.req.query('column') ?? ''
  if (!/^\d+$/.test(column)) throw new InputError('Select a valid CSV column.')
  c.header('Cache-Control','no-store')
  return c.json({values:await importAmountTypeValues(db,record,Number(column))})
})

importConfigurationRoutes.on(['PUT','PATCH','POST'],'/imports/:id/configuration',async(c)=>{
  const id = c.req.param('id')
  const data = await form(c)
  await configureImport(c.env.DB,id,data)
  return redirect(c,`/imports/${id}/clean`,Object.keys(data).some((key)=>key.startsWith('import[')) ? 'Import configured successfully.' : undefined)
})
