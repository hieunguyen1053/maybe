import type { ImportRow } from '../../jobs/application_job'
import { InputError, rows } from '../application_record'

export async function importAmountTypeValues(db: D1Database, record: ImportRow, column: number) {
  const headers = JSON.parse(record.headers) as string[]
  if (!Number.isInteger(column) || column < 0 || column >= headers.length) throw new InputError('Select a valid CSV column.')
  const values = new Set<string>()
  let cursor = 0
  for (;;) {
    const page = await rows<{ position: number; value: string | null }>(db, `SELECT position,json_extract(cells,?) AS value
      FROM import_rows WHERE import_id=? AND position>? ORDER BY position LIMIT 250`, `$[${column}]`, record.id, cursor)
    for (const row of page) {
      const value = row.value?.trim()
      if (value) values.add(value)
    }
    if (page.length < 250) break
    cursor = page.at(-1)!.position
  }
  return [...values]
}

export async function validateImportInflowValue(db: D1Database, record: ImportRow, column: unknown, value: unknown) {
  if (typeof column !== 'number' || typeof value !== 'string' || !value)
    throw new InputError('Choose an amount type column and income value.')
  const values = await importAmountTypeValues(db,record,column)
  if (!values.includes(value)) throw new InputError('Select an income value found in the mapped CSV column.')
}
