/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import type { Bindings } from '../../config/worker_types'
import { familyToday, first, rows, sql } from '../../app/models/application_record'
import { bulkTransactions, deleteEntry, saveAccount, saveTransaction, saveValuation, updateCurrentBalance } from '../../app/models/ledger'
import { shiftDate } from '../../app/models/period'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const db = env.DB
const queue = {send:async()=>{}} as unknown as Bindings['JOBS']
let today:string

beforeAll(async()=>{
  await applyD1Migrations(db,env.TEST_MIGRATIONS)
  today=await familyToday(db)
})

function beforeWrite(callback:()=>Promise<void>) {
  let entered=false
  return new Proxy(db,{
    get(target,key) {
      if (key==='batch') return async(statements:D1PreparedStatement[])=>{
        if (!entered) {
          entered=true
          await callback()
        }
        return target.batch(statements)
      }
      const member=Reflect.get(target,key,target)
      return typeof member==='function'?member.bind(target):member
    },
  })
}

function valuations(account:string) {
  return rows<{id:string;valuation_id:string;date:string;amount:string;name:string;notes:string|null}>(db,
    `SELECT id,valuation_id,date,amount,name,notes FROM ledger
     WHERE account_id=? AND kind='valuation' AND valuation_type='reconciliation' ORDER BY date`,account)
}

function opening(account:string) {
  return first(db,'SELECT opening_date,opening_balance FROM accounts WHERE id=?',account)
}

test('two daily reconciliation saves reuse the committed entry and preserve its omitted fields',async()=>{
  const account=await saveAccount(db,{name:'Two saves on the same day',type:'depository',currency:'VND'})
  const input={account_id:account,date:today}
  let firstSave:Awaited<ReturnType<typeof valuations>>[number]
  const overlapping=beforeWrite(async()=>{
    await saveValuation(db,{...input,amount:'219000',name:'First save',notes:'Keep this note'})
    firstSave=(await valuations(account))[0]
  })
  await saveValuation(overlapping,{...input,amount:'225000'})
  expect(await valuations(account)).toEqual([{...firstSave!,amount:'225000'}])
})

test('a dated create never moves a row that another request just moved away',async()=>{
  const account=await saveAccount(db,{name:'Move and recreate daily reconciliation',type:'depository',currency:'VND'})
  const priorDay=shiftDate(today,-2)
  await saveValuation(db,{account_id:account,date:today,amount:'10000',name:'Moving entry'})
  const [original]=await valuations(account)
  await saveValuation(beforeWrite(async()=>{
    await saveValuation(db,{account_id:account,date:priorDay,amount:'20000'},original.id)
  }),{account_id:account,date:today,amount:'30000',name:'New entry'})
  const [moved,created]=await valuations(account)
  expect(moved).toEqual({...original,date:priorDay,amount:'20000'})
  expect(created).toMatchObject({date:today,amount:'30000',name:'New entry'})
  expect(created.id).not.toBe(original.id)
  expect(created.valuation_id).not.toBe(original.valuation_id)
})

test('an explicit move onto a concurrently occupied date rolls back all reconciliation writes',async()=>{
  const account=await saveAccount(db,{name:'Colliding reconciliation dates',type:'depository',currency:'VND'})
  const priorDay=shiftDate(today,-1)
  await saveValuation(db,{account_id:account,date:priorDay,amount:'10000'})
  const [original]=await valuations(account)
  let afterCreate:Awaited<ReturnType<typeof valuations>>
  const overlapping=beforeWrite(async()=>{
    await saveValuation(db,{account_id:account,date:today,amount:'20000'},undefined,queue)
    afterCreate=await valuations(account)
  })
  await expect(saveValuation(overlapping,{account_id:account,date:today,amount:'30000'},original.id,queue))
    .rejects.toMatchObject({status:422,message:'This account already has a valuation for this date.'})
  expect(await valuations(account)).toEqual(afterCreate!)
  expect(await rows(db,'SELECT ref FROM jobs WHERE sync_scope=\'account\' AND ref=?',account)).toEqual([{ref:account}])
})

test('opening summary uses the post-delete ledger and a late edit cannot restore a deleted anchor',async()=>{
  const before=shiftDate(today,-8)
  const next=shiftDate(today,-3)
  const account=await saveAccount(db,{name:'Opening anchor removal',type:'depository',currency:'VND',opening_date:before,opening_balance:'500000'})
  const anchor=account+':opening'
  await saveValuation(db,{account_id:account,date:shiftDate(today,-5),amount:'219000'})
  const [reconciliation]=await valuations(account)
  await saveTransaction(db,{account_id:account,date:today,amount:'-20000',name:'Latest income'})
  let afterDeletion:number
  const staleEdit=beforeWrite(async()=>{
    await bulkTransactions(beforeWrite(async()=>{
      await saveValuation(db,{account_id:account,date:next,amount:'235000'},reconciliation.id)
    }),{ids:[anchor],action:'delete'})
    afterDeletion=(await first<{revision:number}>(db,'SELECT revision FROM ledger_revision WHERE id=1'))!.revision
  })
  await expect(saveValuation(staleEdit,{account_id:account,date:before,amount:'600000'},anchor,queue))
    .rejects.toMatchObject({status:404,message:'Valuation not found.'})
  expect(await opening(account)).toEqual({opening_date:next,opening_balance:'0'})
  expect(await first(db,'SELECT id FROM entries WHERE id=?',anchor)).toBeNull()
  expect(await first(db,'SELECT revision FROM ledger_revision WHERE id=1')).toEqual({revision:afterDeletion!})
  expect(await first(db,'SELECT id FROM jobs WHERE sync_scope=\'account\' AND ref=?',account)).toBeNull()
  const [calculated]=await env.COMPUTE.getByName('report').accountsById([account])
  expect(calculated).toMatchObject({opening_date:next,opening_balance:'0',balance:'255000'})
})

test('a daily save on the opening date updates the existing anchor and its summary together',async()=>{
  const start=shiftDate(today,-5)
  const account=await saveAccount(db,{name:'Same date as an opening anchor',type:'depository',currency:'VND',opening_date:start,opening_balance:'500000'})
  const anchor=account+':opening'
  await sql(db,'UPDATE entries SET notes=? WHERE id=?','Opening note',anchor).run()
  const previous=await first<{valuation_id:string}>(db,'SELECT valuation_id FROM entries WHERE id=?',anchor)
  await saveValuation(db,{account_id:account,date:start,amount:'219000'})
  expect(await opening(account)).toEqual({opening_date:start,opening_balance:'219000'})
  expect(await first(db,'SELECT valuation_id,valuation_type,amount,notes FROM entries WHERE id=?',anchor))
    .toEqual({...previous,valuation_type:'opening_anchor',amount:'219000',notes:'Opening note'})
  expect(await valuations(account)).toEqual([])
})

test('recreating an opening balance gives the new entry a fresh identity',async()=>{
  const account=await saveAccount(db,{name:'Recreated opening anchor',type:'depository',currency:'VND',opening_balance:'500000'})
  const oldId=account+':opening'
  const edit=beforeWrite(async()=>{
    await deleteEntry(db,oldId)
    const restoring=beforeWrite(async()=>{
      await updateCurrentBalance(db,account,'0','219000')
    })
    await updateCurrentBalance(restoring,account,'0','500000')
  })
  await expect(saveValuation(edit,{account_id:account,date:shiftDate(today,-4),amount:'100000'},oldId,queue))
    .rejects.toMatchObject({status:404})
  const recreated=await rows<{id:string;amount:string}>(db,
    "SELECT id,amount FROM ledger WHERE account_id=? AND valuation_type='opening_anchor'",account)
  expect(recreated).toMatchObject([{amount:'219000'}])
  expect(recreated[0].id).not.toBe(oldId)
  expect(await opening(account)).toMatchObject({opening_balance:'219000'})
})
