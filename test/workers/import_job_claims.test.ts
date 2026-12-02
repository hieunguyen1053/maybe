/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import type { Bindings } from '../../config/worker_types'
import { appendDraft, createDraft, getImport, processJob, revertImport, scheduleAccountDeletion, submitImport } from '../../app/jobs/application_job'
import { familyToday, first, InputError, rows, sql } from '../../app/models/application_record'
import { saveAccount, saveTransaction } from '../../app/models/ledger'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const db = env.DB
const owner = 'import-claim-owner'
const background = {...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
const config = {map_date:'0',map_amount:'1',map_name:'2',map_account:'3',map_category:'4',date_format:'%Y-%m-%d'}

beforeAll(async()=>{
  await applyD1Migrations(db,env.TEST_MIGRATIONS)
  await sql(db,`INSERT INTO users(id,email,name,password_hash,role)
    VALUES (?,'owner@import-claims.test','Owner','test-credential','owner')`,owner).run()
})

async function draft(accountName:string,amount:string,quantity=1,category='') {
  const id = await createDraft(db,owner,{kind:'transactions',filename:'claims.csv',headers:['Date','Amount','Name','Account','Category']})
  const date = await familyToday(db)
  await appendDraft(db,id,{start:1,rows:Array.from({length:quantity},(_,index)=>[date,amount,`CSV row ${index}`,accountName,category])})
  return id
}

async function jobId(importId:string,kind:'import'|'revert'='import') {
  return (await first<{id:string}>(db,'SELECT id FROM jobs WHERE ref=? AND kind=? ORDER BY created_at DESC',importId,kind))!.id
}

const revision = async()=> (await first<{revision:number}>(db,'SELECT revision FROM ledger_revision WHERE id=1'))!.revision
const expire = (job:string)=>sql(db,'UPDATE jobs SET lease=0 WHERE id=?',job).run()
const jobState = (id:string)=>first<{state:string;cursor:string;error:string|null}>(db,'SELECT state,cursor,error FROM jobs WHERE id=?',id)

function beforeFirstBatch(callback:()=>Promise<void>):Bindings {
  let seen = false
  const intercepted = new Proxy(db,{
    get(target,key) {
      if (key==='batch') return async(statements:D1PreparedStatement[])=>{
        if (!seen) {
          seen=true
          await callback()
        }
        return target.batch(statements)
      }
      const member = Reflect.get(target,key,target)
      return typeof member==='function'?member.bind(target):member
    },
  })
  return {...background,DB:intercepted}
}

test('a replaced importer cannot restage rows or rewind a published cursor',async()=>{
  await saveAccount(db,{name:'Chunk target',type:'depository',currency:'VND'})
  const id = await draft('Chunk target','-121',16,'Published by replacement')
  await submitImport(background,id,config)
  const job = await jobId(id)
  let newerRevision:number|undefined
  const old = beforeFirstBatch(async()=>{
    await expire(job)
    for (let step=0;step<3;step++) await processJob(background,job)
    expect((await getImport(db,id)).status).toBe('complete')
    newerRevision=await revision()
  })
  await processJob(old,job)
  expect(await getImport(db,id)).toMatchObject({status:'complete',processed:16,error:null})
  expect(await jobState(job)).toEqual({state:'complete',cursor:'16',error:null})
  expect(await revision()).toBe(newerRevision)
  expect(await first(db,'SELECT COUNT(*) AS count FROM ledger WHERE import_id=? AND category_id IS NOT NULL',id)).toEqual({count:16})
  expect(await first(db,`SELECT COUNT(*) AS count FROM import_entry_labels s JOIN entries e ON e.id=s.entry_id WHERE e.import_id=?`,id))
    .toEqual({count:0})
})

test('publishes before matching transfers and ignores a failure from the previous owner',async()=>{
  await saveAccount(db,{name:'Transfer CSV target',type:'depository',currency:'VND'})
  const other = await saveAccount(db,{name:'Matching counterpart',type:'depository',currency:'VND'})
  const counterpart = await saveTransaction(db,{account_id:other,name:'Existing counterpart',date:await familyToday(db),amount:'-7700011'})
  const id = await draft('Transfer CSV target','-7700011')
  await submitImport(background,id,config)
  const job = await jobId(id)
  await processJob(background,job)
  const manual = ()=>first<{kind:string;transfer_id:string|null}>(db,'SELECT kind,transfer_id FROM entries WHERE id=?',counterpart)
  let newerRevision:number|undefined
  await processJob(beforeFirstBatch(async()=>{
    expect(await manual()).toEqual({kind:'transaction',transfer_id:null})
    expect(await first(db,'SELECT id FROM ledger WHERE import_id=?',id)).toBeNull()
    await expire(job)
    await processJob(background,job)
    expect((await getImport(db,id)).status).toBe('complete')
    newerRevision=await revision()
    throw new InputError('Late failure from the superseded import worker')
  }),job)
  expect((await getImport(db,id)).status).toBe('complete')
  expect(await jobState(job)).toMatchObject({state:'complete',error:null})
  expect(await revision()).toBe(newerRevision)
  expect(await manual()).toEqual({kind:'transaction',transfer_id:null})

  const sync = (await first<{id:string}>(db,"SELECT id FROM jobs WHERE sync_scope='family' AND state='pending' LIMIT 1"))!.id
  await processJob(background,sync)
  const children = await rows<{id:string}>(db,"SELECT id FROM jobs WHERE sync_parent_id=? AND sync_scope='account'",sync)
  for(const {id:child} of children) await processJob(background,child)
  const matched = await manual()
  expect(matched).toMatchObject({kind:'transfer',transfer_id:expect.any(String)})
  expect(await first(db,'SELECT transfer_id FROM ledger WHERE import_id=?',id)).toEqual({transfer_id:matched!.transfer_id})

  await revertImport(background,id)
  const revert = await jobId(id,'revert')
  let revertedRevision:number|undefined
  await processJob(beforeFirstBatch(async()=>{
    await expire(revert)
    await processJob(background,revert)
    revertedRevision=await revision()
  }),revert)
  expect(await getImport(db,id)).toMatchObject({status:'draft',processed:0,error:null})
  expect(await revision()).toBe(revertedRevision)
  expect(await jobState(revert)).toMatchObject({state:'complete',error:null})
  expect(await manual()).toEqual({kind:'transaction',transfer_id:null})
  expect(await first(db,'SELECT id FROM entries WHERE import_id=?',id)).toBeNull()
})

test('blocks deletion of mapped targets during publication and rechecks targets when queuing',async()=>{
  const protectedAccount = await saveAccount(db,{name:'Mapped deletion target',type:'depository',currency:'VND'})
  const enrolled = await draft('Mapped deletion target','-221')
  await submitImport(background,enrolled,config)
  await expect(scheduleAccountDeletion(background,protectedAccount)).rejects.toThrow('This account has an import in progress.')
  expect(await first(db,'SELECT status FROM accounts WHERE id=?',protectedAccount)).toEqual({status:'active'})
  expect(await first(db,"SELECT id FROM jobs WHERE kind='account_delete' AND ref=?",protectedAccount)).toBeNull()

  const disappearing = await saveAccount(db,{name:'Disappearing mapped target',type:'depository',currency:'VND'})
  const candidate = await draft('Disappearing mapped target','-222')
  await expect(submitImport(beforeFirstBatch(async()=>{
    await scheduleAccountDeletion(background,disappearing)
  }),candidate,config)).rejects.toThrow('The import changed while publishing.')
  expect((await getImport(db,candidate)).status).toBe('draft')
  expect(await first(db,"SELECT id FROM jobs WHERE kind='import' AND ref=?",candidate)).toBeNull()
  expect(await first(db,"SELECT COUNT(*) AS count FROM jobs WHERE kind='account_delete' AND ref=?",disappearing)).toEqual({count:1})
})
