/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import { strFromU8, unzipSync } from 'fflate'
import type { Bindings } from '../../config/worker_types'
import { familyToday, first, rows, sql } from '../../app/models/application_record'
import { createFamilyExport, downloadFamilyExport } from '../../app/models/family_export'
import { insertEntry, saveAccount, saveBudget } from '../../app/models/ledger'
import { familyExportMessage, processFamilyExport, writeFamilyExport, type FamilyExportJob } from '../../app/jobs/family_data_export_job'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const db = env.DB
const owner = 'family-export-owner'
const revision = async()=>(await first<{revision:number}>(db,'SELECT revision FROM ledger_revision WHERE id=1'))!.revision
const state = (id:string)=>first<{status:string;attempts:number;size:number|null}>(db,
  'SELECT status,attempts,size FROM family_exports WHERE id=?',id)

function mockedExport(handler:(job:FamilyExportJob)=>Promise<void>):Bindings {
  return {...env,COMPUTE:{getByName:()=>({writeFamilyExport:handler})} as unknown as Bindings['COMPUTE']}
}

async function download(id:string) {
  const archive = await downloadFamilyExport(db,id)
  if (!archive) throw new Error('Export is not ready')
  return new Uint8Array(await new Response(archive.body).arrayBuffer())
}

beforeAll(async()=>{
  await applyD1Migrations(db,env.TEST_MIGRATIONS)
  await sql(db,'INSERT INTO users(id,email,name,password_hash,role) VALUES (?,?,?,?,?)',
    owner,'owner@export.test','Owner','unused-credential','owner').run()
})

test('retries a job if a budget changes after the export revision was captured',async()=>{
  const id = await createFamilyExport(db,owner)
  const month = (await familyToday(db)).slice(0,7)
  const racing = mockedExport(async(job)=>{
    const stale = await revision()
    await saveBudget(db,{month,budgeted_spending:'219000'})
    await writeFamilyExport(env,job,stale,{})
  })
  await expect(processFamilyExport(racing,familyExportMessage(id))).rejects.toThrow('revision')
  expect(await state(id)).toEqual({status:'pending',attempts:1,size:null})
  expect(await rows(db,'SELECT position FROM family_export_chunks WHERE export_id=?',id)).toEqual([])
  await processFamilyExport(env,familyExportMessage(id))
  expect(await state(id)).toMatchObject({status:'completed',attempts:2})
  const archive = unzipSync(await download(id))
  expect(strFromU8(archive['all.ndjson'])).toContain('"budgeted_spending":"219000.0"')
})

test('recovers an expired processing lease and preserves the replacement ZIP',async()=>{
  const id = await createFamilyExport(db,owner)
  let start!:()=>void
  let release!:()=>void
  const started = new Promise<void>((resolve)=>{start=resolve})
  const held = new Promise<void>((resolve)=>{release=resolve})
  const old = processFamilyExport(mockedExport(async(job)=>{
    const stamp = await revision()
    start()
    await held
    await writeFamilyExport(env,job,stamp,{})
  }),familyExportMessage(id))
  try {
    await started
    await processFamilyExport(env,familyExportMessage(id))
    expect(await state(id)).toMatchObject({status:'processing',attempts:1})
    await sql(db,'UPDATE family_exports SET lease_until=0 WHERE id=?',id).run()
    await processFamilyExport(env,familyExportMessage(id))
    expect(await state(id)).toMatchObject({status:'completed',attempts:2})
    const firstArchive = await download(id)
    release()
    await old
    expect(await download(id)).toEqual(firstArchive)
  } finally {
    release()
    await old
  }
})

test('downloads a complete multi-chunk ZIP and omits rows from unpublished imports',async()=>{
  const account = await saveAccount(db,{name:'Archive fixtures',currency:'VND',type:'depository'})
  const date = await familyToday(db)
  const hiddenImport = crypto.randomUUID()
  await sql(db,`INSERT INTO imports(id,owner_id,kind,filename,status,headers)
    VALUES (?,?,'transactions','uploading.csv','processing','[]')`,hiddenImport,owner).run()
  await db.batch([
    ...Array.from({length:135},(_,index)=>insertEntry(db,crypto.randomUUID(),{
      accountId:account,date,currency:'VND',amount:'1000',name:'Archive sample '+index,
      notes:Buffer.from(crypto.getRandomValues(new Uint8Array(1800))).toString('base64'),
    })),
    insertEntry(db,crypto.randomUUID(),{accountId:account,date,currency:'VND',amount:'9000',name:'Unpublished row',importId:hiddenImport}),
  ])
  const id = await createFamilyExport(db,owner)
  await processFamilyExport(env,familyExportMessage(id))
  const bytes = await download(id)
  const chunks = await rows<{position:number;size:number}>(db,
    'SELECT position,length(contents) AS size FROM family_export_chunks WHERE export_id=? ORDER BY position',id)
  expect(chunks.length).toBeGreaterThan(1)
  expect(chunks.map(({position})=>position)).toEqual(chunks.map((_,index)=>index))
  expect(chunks.reduce((size,part)=>size+part.size,0)).toBe(bytes.byteLength)
  const zip = unzipSync(bytes)
  expect(strFromU8(zip['transactions.csv']).match(/Archive sample /g)).toHaveLength(135)
  expect(strFromU8(zip['transactions.csv'])).not.toContain('Unpublished row')
  expect(strFromU8(zip['all.ndjson'])).not.toContain('Unpublished row')
})
