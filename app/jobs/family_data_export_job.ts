import { first, rows, sql } from '../models/application_record'
import { buildFamilyArchive } from '../models/family/data_exporter'
import type { Bindings } from '../../config/worker_types'

const prefix = 'family-export:'
export const familyExportMessage = (id: string) => prefix + id
export const isFamilyExportMessage = (id: string) => id.startsWith(prefix)

export async function processFamilyExport(env: Bindings, message: string) {
  const id = message.slice(prefix.length)
  const db = env.DB
  const record = await sql(db, "UPDATE family_exports SET status='processing' WHERE id=? AND status='pending' RETURNING created_at", id)
    .first<{ created_at: string }>()
  if (!record) return
  try {
    await env.COMPUTE.getByName('family-export').writeFamilyExport(id, record.created_at)
  } catch (error) {
    await sql(db, "UPDATE family_exports SET status='failed' WHERE id=? AND status='processing'", id).run()
    console.warn('Family export failed', { id, name: error instanceof Error ? error.name : 'unknown' })
  }
}

export async function scheduleFamilyExports(env: Bindings) {
  const list = await rows<{ id: string }>(env.DB, "SELECT id FROM family_exports WHERE status='pending' ORDER BY created_at LIMIT 5")
  if (list.length) await env.JOBS.sendBatch(list.map(({ id }) => ({ body: { id: familyExportMessage(id) } })))
}

export async function writeFamilyExport(env: Bindings, id: string, createdAt: string, balances: Record<string, string | {balance:string;cash:string}>) {
  const db = env.DB
  const revision = await first<{ revision: number }>(db, 'SELECT revision FROM ledger_revision WHERE id=1')
  const data = await buildFamilyArchive(db, createdAt, balances)
  const statements = [sql(db, 'DELETE FROM family_export_chunks WHERE export_id=?', id)]
  const size = 262_144
  for (let offset = 0; offset < data.length; offset += size) {
    statements.push(sql(db, 'INSERT INTO family_export_chunks(export_id,position,contents) VALUES (?,?,?)',
      id, offset / size, data.slice(offset, offset + size)))
  }
  const result = await db.batch([
    ...statements,
    sql(db, `UPDATE family_exports SET status='completed',size=? WHERE id=?
      AND (SELECT revision FROM ledger_revision WHERE id=1)=?`, data.length, id, revision?.revision ?? 0),
  ])
  if (!result.at(-1)?.meta.changes) throw new Error('Ledger changed during export')
}
