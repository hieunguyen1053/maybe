import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'
import { getImport, importValues } from '../../jobs/application_job'
import { InputError, sql } from '../../models/application_record'
import { importMappingSteps, mappingPatch, normalizeMappingChoice } from '../../models/import/mapping'
import { editableImportStatus, importEditable } from '../../models/import/lifecycle'
import { backPath, form, redirect } from '../application_controller'

export const importMappingRoutes = new Hono<Environment>()

importMappingRoutes.on(['PATCH','PUT','POST'],'/imports/:id/mappings/:mappingId',async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const record = await getImport(db,id)
  if (!importEditable(record)) throw new InputError('This import cannot be edited while processing or after completion.',409)
  const mapping = JSON.parse(record.mapping)
  const mappingId = c.req.param('mappingId')
  const steps = importMappingSteps(record,await importValues(db,record),mapping.__resources ?? {})
  const step = steps.find(({rows})=>rows.some(({id})=>id===mappingId))
  const row = step?.rows.find(({id})=>id===mappingId)
  if (!row || !step) throw new InputError('Mapping not found.',404)
  const data = await form(c)
  if ((data['import_mapping[key]'] !== undefined && data['import_mapping[key]'] !== row.key) ||
      (data['import_mapping[type]'] !== undefined && data['import_mapping[type]'] !== step.type) ||
      (data['import_mapping[mappable_type]'] !== undefined && data['import_mapping[mappable_type]'] !== step.mappable))
    throw new InputError('Mapping does not match this import.',422)
  const submitted = data[step.mappable ? 'import_mapping[mappable_id]' : 'import_mapping[value]']
  if (typeof submitted !== 'string') throw new InputError('Select a mapping value.')
  const value = normalizeMappingChoice(step.field,submitted)
  const valid = value === '' ? !step.required : value === '__new__' ? row.canCreate : step.options.some((option)=>option.value===value)
  if (!valid) throw new InputError(`Select a valid ${step.label.toLowerCase()}.`)
  const patch = JSON.stringify({__resources:mappingPatch(step.field,row.key,value)})
  const saved = await sql(db,`UPDATE imports SET mapping=json_patch(mapping,?) WHERE id=? AND ${editableImportStatus}
    AND account_id IS ? AND json_remove(mapping,'$.__resources')=json_remove(?,'$.__resources') RETURNING id`,
  patch,id,record.account_id,record.mapping).first()
  if (!saved) throw new InputError('The import changed while saving this mapping. Review the current choices and try again.',409)
  return redirect(c,backPath(c,`/imports/${id}/confirm`))
})
