import { first, rows, sql } from './application_record'

export type FamilyExport = { id: string; owner_id: string; status: 'pending' | 'processing' | 'completed' | 'failed'; size: number | null; created_at: string }

export async function createFamilyExport(db: D1Database, owner: string) {
  const id = crypto.randomUUID()
  await sql(db, 'INSERT INTO family_exports(id,owner_id) VALUES (?,?)', id, owner).run()
  return id
}

export function familyExports(db: D1Database) {
  return rows<FamilyExport>(db, 'SELECT * FROM family_exports ORDER BY created_at DESC,id DESC LIMIT 10')
}

export function exportFilename(record: FamilyExport) {
  return 'ifinance_export_' + record.created_at.replaceAll('-', '').replaceAll(':', '').replace('T', '_').slice(0, 15) + '.zip'
}

export async function downloadFamilyExport(db: D1Database, id: string) {
  const record = await first<FamilyExport>(db, "SELECT * FROM family_exports WHERE id=? AND status='completed'", id)
  if (!record?.size) return null
  let position = 0
  let written = 0
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await first<{ contents: number[] }>(db, 'SELECT contents FROM family_export_chunks WHERE export_id=? AND position=?', id, position++)
      if (!chunk) {
        if (written !== record.size) controller.error(new Error('Export archive is incomplete'))
        else controller.close()
        return
      }
      const bytes = Uint8Array.from(chunk.contents)
      written += bytes.byteLength
      controller.enqueue(bytes)
      if (written === record.size) controller.close()
    },
  })
  return { record, body }
}
