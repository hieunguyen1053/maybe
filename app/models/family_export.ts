import { first, InputError, rows, sql } from './application_record'

export type FamilyExport = { id: string; owner_id: string | null; status: 'pending' | 'processing' | 'completed' | 'failed'; size: number | null; created_at: string }

export async function createFamilyExport(db: D1Database, owner: string) {
  const id = crypto.randomUUID()
  const created = await sql(db, `INSERT INTO family_exports(id,owner_id,family_id)
    SELECT ?,u.id,u.family_id FROM users u JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
    WHERE u.id=? AND u.active=1 AND u.role='owner'`,id,owner).run()
  if (!created.meta.changes) throw new InputError('Only the owner can perform this action.',403)
  return id
}

export function familyExports(db: D1Database) {
  return rows<FamilyExport>(db, `SELECT * FROM family_exports WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1)
    ORDER BY created_at DESC,id DESC LIMIT 10`)
}

export function exportFilename(record: FamilyExport) {
  return 'ifinance_export_' + record.created_at.replaceAll('-', '').replaceAll(':', '').replace('T', '_').slice(0, 15) + '.zip'
}

export async function downloadFamilyExport(db: D1Database, id: string) {
  const record = await first<FamilyExport>(db, `SELECT * FROM family_exports WHERE id=?
    AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`, id)
  if (!record) return undefined
  if (record.status!=='completed'||!record.size) return null
  const expectedSize = record.size
  let position = 0
  let written = 0
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await first<{ contents: number[] }>(db, 'SELECT contents FROM family_export_chunks WHERE export_id=? AND position=?', id, position++)
      if (!chunk) {
        if (written !== expectedSize) controller.error(new Error('Export archive is incomplete'))
        else controller.close()
        return
      }
      const bytes = Uint8Array.from(chunk.contents)
      written += bytes.byteLength
      if (written > expectedSize) {
        controller.error(new Error('Export archive exceeds the recorded size'))
        return
      }
      controller.enqueue(bytes)
      if (written === expectedSize) controller.close()
    },
  })
  return { record, body }
}
