import { rows, sql } from '../models/application_record'
import { streamFamilyArchive } from '../models/family/data_exporter'
import type { Bindings } from '../../config/worker_types'

const prefix = 'family-export:'
const attemptsLimit = 4
const leaseSeconds = 300
const currentFamily = 'family_id=(SELECT family_id FROM family_preferences WHERE id=1)'
const ready = "(status='pending' OR (status='processing' AND lease_until<=unixepoch()))"
const ownedExport = `id=? AND family_id=? AND status='processing' AND lease_token=? AND ${currentFamily}`
export const familyExportMessage = (id: string) => prefix + id
export const isFamilyExportMessage = (id: string) => id.startsWith(prefix)

export type FamilyExportJob = {id:string;createdAt:string;familyId:string;token:string}
type AccountAmounts = string | {balance:string;cash:string}

function ownership(job:FamilyExportJob) {
  return [job.id,job.familyId,job.token] as const
}

export async function processFamilyExport(env: Bindings, message: string) {
  const id = message.slice(prefix.length)
  const db = env.DB
  const token = crypto.randomUUID()
  const record = await sql(db,`UPDATE family_exports SET status='processing',lease_token=?,lease_until=unixepoch()+?,attempts=attempts+1
    WHERE id=? AND ${ready} AND ${currentFamily} AND attempts<? RETURNING created_at,family_id,attempts`,
  token,leaseSeconds,id,attemptsLimit).first<{created_at:string;family_id:string;attempts:number}>()
  if (!record) return
  const job:FamilyExportJob = {id,createdAt:record.created_at,familyId:record.family_id,token}
  try {
    await env.COMPUTE.getByName('family-export').writeFamilyExport(job)
  } catch (error) {
    const retry = record.attempts<attemptsLimit
    const [,updated] = await db.batch([
      sql(db,`DELETE FROM family_export_chunks WHERE export_id=?
        AND EXISTS(SELECT 1 FROM family_exports WHERE ${ownedExport})`,id,...ownership(job)),
      sql(db,`UPDATE family_exports SET status=?,size=NULL,lease_token=NULL,lease_until=0 WHERE ${ownedExport}`,
        retry?'pending':'failed',...ownership(job)),
    ])
    if (!updated.meta.changes) return
    if (retry) throw error
    console.warn('Family export failed',{id,name:error instanceof Error?error.name:'unknown'})
  }
}

export async function scheduleFamilyExports(env: Bindings) {
  const db = env.DB
  const expired = `status='processing' AND lease_until<=unixepoch() AND attempts>=? AND ${currentFamily}`
  await db.batch([
    sql(db,`DELETE FROM family_export_chunks WHERE export_id IN (SELECT id FROM family_exports WHERE ${expired})`,attemptsLimit),
    sql(db,`UPDATE family_exports SET status='failed',size=NULL,lease_token=NULL,lease_until=0 WHERE ${expired}`,attemptsLimit),
  ])
  const list = await rows<{id:string}>(db,`SELECT id FROM family_exports WHERE ${ready} AND ${currentFamily}
    AND attempts<? ORDER BY created_at,id LIMIT 5`,attemptsLimit)
  if (list.length) await env.JOBS.sendBatch(list.map(({id})=>({body:{id:familyExportMessage(id)}})))
}

export async function writeFamilyExport(env:Bindings,job:FamilyExportJob,revision:number,balances:Record<string,AccountAmounts>) {
  const db = env.DB
  const current = ownedExport+' AND (SELECT revision FROM ledger_revision WHERE id=1)=?'
  const guard = [...ownership(job),revision] as const
  const leaseChanged = 'Ledger revision or export lease changed'
  const [,started] = await db.batch([
    sql(db,`DELETE FROM family_export_chunks WHERE export_id=? AND EXISTS(SELECT 1 FROM family_exports WHERE ${current})`,job.id,...guard),
    sql(db,`UPDATE family_exports SET lease_until=unixepoch()+? WHERE ${current}`,leaseSeconds,...guard),
  ])
  if (!started.meta.changes) throw new Error(leaseChanged)

  const chunk = new Uint8Array(262_144)
  let size = 0
  let filled = 0
  let position = 0
  async function flush() {
    if (!filled) return
    const [inserted] = await db.batch([
      sql(db,`INSERT INTO family_export_chunks(export_id,position,contents)
        SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM family_exports WHERE ${current})`,job.id,position,chunk.slice(0,filled),...guard),
      sql(db,`UPDATE family_exports SET lease_until=unixepoch()+? WHERE ${current}`,leaseSeconds,...guard),
    ])
    if (!inserted.meta.changes) throw new Error(leaseChanged)
    size += filled
    position++
    filled = 0
  }
  await streamFamilyArchive(db,job.createdAt,balances,async(bytes)=>{
    let offset = 0
    while (offset<bytes.byteLength) {
      const length = Math.min(chunk.byteLength-filled,bytes.byteLength-offset)
      chunk.set(bytes.subarray(offset,offset+length),filled)
      offset += length
      filled += length
      if (filled===chunk.byteLength) await flush()
    }
  })
  await flush()
  const completed = await sql(db,`UPDATE family_exports SET status='completed',size=?,lease_token=NULL,lease_until=0
    WHERE ${current}`,size,...guard).run()
  if (!completed.meta.changes) throw new Error(leaseChanged)
}
