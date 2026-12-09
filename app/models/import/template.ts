import type { ImportRow } from '../../jobs/application_job'
import { first, InputError, sql } from '../application_record'

export function suggestedImportTemplate(db: D1Database, record: ImportRow, templateId?: string) {
  return first<ImportRow>(db, `SELECT * FROM imports WHERE family_id=? AND kind=? AND account_id IS ?
    AND status='complete' ${templateId ? 'AND id=?' : ''} ORDER BY created_at DESC,id DESC LIMIT 1`,
  record.family_id,record.kind,record.account_id,...(templateId ? [templateId] : []))
}

export async function applyImportTemplate(db: D1Database, record: ImportRow, template: ImportRow, fields: readonly string[]) {
  if (record.status !== 'draft') throw new InputError('This import is not a draft.',409)
  const oldHeaders = JSON.parse(template.headers) as string[]
  const newHeaders = JSON.parse(record.headers) as string[]
  const source = JSON.parse(template.mapping)
  const mapping = JSON.parse(record.mapping)
  for (const field of fields) {
    delete mapping[field]
    const sourceIndex = source[field]
    if (typeof sourceIndex !== 'number') continue
    const index = newHeaders.indexOf(oldHeaders[sourceIndex])
    if (index !== -1) mapping[field] = index
  }
  const configuration = {...mapping.__configuration}
  for (const field of ['dateFormat','numberFormat','signageConvention']) {
    const value = source.__configuration?.[field]
    if (typeof value === 'string') configuration[field] = value
  }
  mapping.__configuration = configuration
  mapping.__templatePending = true
  const saved = await sql(db, `UPDATE imports SET mapping=? WHERE id=? AND status='draft' AND mapping=? AND account_id IS ?
    AND headers=? RETURNING id`, JSON.stringify(mapping),record.id,record.mapping,record.account_id,record.headers).first()
  if (!saved) throw new InputError('The import changed while applying the template. Review the current configuration.',409)
}
