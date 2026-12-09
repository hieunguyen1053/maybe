/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, expect, test, vi } from 'vitest'
import { processJob, runRule } from '../../app/jobs/application_job'
import { familyToday, first, rows, sql, touchLedger } from '../../app/models/application_record'
import { insertEntry, saveAccount, saveLabel } from '../../app/models/ledger'
import { findRule, groupsFor, saveRule } from '../../app/models/rule'
import { shiftDate } from '../../app/models/period'
import type { Bindings } from '../../config/worker_types'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const app = (workerExports as unknown as {default:Fetcher}).default
const host = 'http://rule-fidelity.test'
let cookie:string

function request(path:string,method='GET',data?:Record<string,string>) {
  return app.fetch(host+path,{method,redirect:'manual',headers:{Origin:host,Cookie:cookie??'','Turbo-Frame':'modal'},
    body:data&&new URLSearchParams(data)})
}

beforeAll(async()=>{
  await applyD1Migrations(env.DB,env.TEST_MIGRATIONS)
  const password = 'rules-fixture-password'
  const hash = await env.COMPUTE.getByName('passwords').hash(password)
  await sql(env.DB,`INSERT INTO users(id,email,name,password_hash,role,onboarded_at)
    VALUES ('rule-fidelity-owner','owner@rule-fidelity.test','Owner',?,'owner','2026-01-01')`,hash).run()
  const login = await request('/sessions','POST',{email:'owner@rule-fidelity.test',password})
  expect(login.status).toBe(303)
  cookie = login.headers.get('Set-Cookie')!.split(';')[0]
})

test('does not record rule enrichments or bump the ledger for identical values',async()=>{
  const db=env.DB
  const account=await saveAccount(db,{name:'Rule no-op account',type:'depository',currency:'VND'})
  const category=await saveLabel(db,'categories',{name:'Rule no-op category',classification:'expense'})
  const tag=await saveLabel(db,'tags',{name:'Rule no-op tag'})
  const entry='rule-noop-entry'
  await db.batch([
    insertEntry(db,entry,{accountId:account,domainId:'rule-noop-transaction',name:'No-op rule candidate',date:await familyToday(db),
      amount:'250',currency:'VND',category,categoryLocked:false}),
    sql(db,'INSERT INTO entry_tags(entry_id,tag_id) VALUES (?,?)',entry,tag),
  ])
  const base={active:'1',condition_0_0_field:'name',condition_0_0_operator:'=',condition_0_0_value:'No-op rule candidate'}
  const categoryRule=await saveRule(db,{...base,name:'Same category rule',action_kind_0:'category',action_value_0_category:category})
  const tagRule=await saveRule(db,{...base,name:'Same tag rule',action_kind_0:'tag',action_value_0_tag:tag})
  const background={...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
  async function apply(id:string) {
    await runRule(background,id)
    const job=(await first<{id:string}>(db,"SELECT id FROM jobs WHERE kind='rule' AND ref=?",id))!
    for(let step=0;step<10;step++) {
      if((await first<{state:string}>(db,'SELECT state FROM jobs WHERE id=?',job.id))?.state==='complete') break
      await processJob(background,job.id)
    }
    expect(await first(db,'SELECT state FROM jobs WHERE id=?',job.id)).toEqual({state:'complete'})
  }

  try {
    const initial=await first<{revision:number;updated_at:string}>(db,'SELECT revision,(SELECT updated_at FROM entries WHERE id=?) AS updated_at FROM ledger_revision WHERE id=1',entry)
    await apply(categoryRule)
    expect(await first<{revision:number}>(db,'SELECT revision FROM ledger_revision WHERE id=1')).toEqual({revision:initial!.revision})
    expect(await rows(db,"SELECT id FROM data_enrichments WHERE enrichable_id='rule-noop-transaction' AND source='rule'")).toEqual([])

    await apply(tagRule)
    expect(await first<{revision:number}>(db,'SELECT revision FROM ledger_revision WHERE id=1')).toEqual({revision:initial!.revision})
    expect(await first<{updated_at:string}>(db,'SELECT updated_at FROM entries WHERE id=?',entry)).toEqual({updated_at:initial!.updated_at})
    expect(await rows(db,'SELECT tag_id FROM entry_tags WHERE entry_id=?',entry)).toEqual([{tag_id:tag}])
    expect(await rows(db,"SELECT id FROM data_enrichments WHERE enrichable_id='rule-noop-transaction' AND attribute_name='tag_ids' AND source='rule'")).toEqual([])
  } finally {
    await db.batch([sql(db,"DELETE FROM jobs WHERE kind='rule' AND ref IN (?,?)",categoryRule,tagRule),
      sql(db,'DELETE FROM rules WHERE id IN (?,?)',categoryRule,tagRule),sql(db,'DELETE FROM accounts WHERE id=?',account),
      sql(db,'DELETE FROM categories WHERE id=?',category),sql(db,'DELETE FROM tags WHERE id=?',tag),touchLedger(db)])
  }
})

test('a rule action snapshots its matching entries before applying across pages',async()=>{
  const db=env.DB
  const account=await saveAccount(db,{name:'Rule action snapshot account',type:'depository',currency:'VND'})
  const category=await saveLabel(db,'categories',{name:'Rule action snapshot category',classification:'expense'})
  const day=await familyToday(db)
  const originalIds=Array.from({length:21},(_,index)=>'!rule-action-snapshot-'+String(index).padStart(2,'0'))
  const changedConditionId='yy-rule-action-snapshot-condition-changed'
  const lateId='zz-rule-action-snapshot-late'
  await db.batch([...originalIds.map((id)=>insertEntry(db,id,{accountId:account,name:'Batch snapshot candidate',date:day,amount:'25',currency:'VND'})),
    insertEntry(db,changedConditionId,{accountId:account,name:'Not a candidate yet',date:day,amount:'25',currency:'VND'})])
  const rule=await saveRule(db,{name:'Rule action snapshot',active:'1',effective_date:day,
    condition_0_0_field:'name',condition_0_0_operator:'=',condition_0_0_value:'Batch snapshot candidate',
    action_kind_0:'category',action_value_0_category:category})
  const background={...env,JOBS:{send:async()=>{}} as unknown as Bindings['JOBS']}
  try {
    await runRule(background,rule)
    const job=(await first<{id:string}>(db,"SELECT id FROM jobs WHERE kind='rule' AND ref=?",rule))!.id
    await processJob(background,job)
    await processJob(background,job)
    expect(await first(db,'SELECT COUNT(*) AS count FROM entries WHERE id IN (SELECT value FROM json_each(?)) AND category_id=?',
      JSON.stringify(originalIds),category)).toEqual({count:0})

    await sql(db,"UPDATE entries SET name='Batch snapshot candidate' WHERE id=?",changedConditionId).run()
    await processJob(background,job)
    expect(await first(db,'SELECT COUNT(*) AS count FROM entries WHERE id IN (SELECT value FROM json_each(?)) AND category_id=?',
      JSON.stringify(originalIds.slice(0,20)),category)).toEqual({count:20})

    await insertEntry(db,lateId,{accountId:account,name:'Batch snapshot candidate',date:day,amount:'25',currency:'VND'}).run()
    await sql(db,"UPDATE entries SET created_at='2000-01-01T00:00:00.000Z' WHERE id=?",lateId).run()
    for(let step=0;step<10;step++) {
      if((await first<{state:string}>(db,'SELECT state FROM jobs WHERE id=?',job))?.state==='complete') break
      await processJob(background,job)
    }
    expect(await first(db,'SELECT state FROM jobs WHERE id=?',job)).toEqual({state:'complete'})
    expect(await first(db,'SELECT COUNT(*) AS count FROM entries WHERE id IN (SELECT value FROM json_each(?)) AND category_id=?',
      JSON.stringify(originalIds),category)).toEqual({count:21})
    expect(await first(db,'SELECT category_id FROM entries WHERE id=?',lateId)).toEqual({category_id:null})
    expect(await first(db,'SELECT category_id FROM entries WHERE id=?',changedConditionId)).toEqual({category_id:null})
    expect(await first(db,'SELECT COUNT(*) AS count FROM rule_action_scope WHERE job_id=?',job)).toEqual({count:0})
  } finally {
    await db.batch([sql(db,"DELETE FROM jobs WHERE ref=? AND kind='rule'",rule),sql(db,'DELETE FROM rules WHERE id=?',rule),
      sql(db,'DELETE FROM accounts WHERE id=?',account),sql(db,'DELETE FROM categories WHERE id=?',category)])
  }
})

test('previews and applies rules using exact Rails thresholds and preserves manual locks',async()=>{
  const db = env.DB
  const account = await saveAccount(db,{name:'Rule amount fixture',type:'depository',currency:'VND'})
  const date = shiftDate(await familyToday(db),-1)
  const fixtures = [
    ['below','12.3456',false], ['above','12.3457',false], ['negative','-12.3456',false], ['zero','0',false], ['locked','12.3457',true],
  ] as const
  await db.batch(fixtures.map(([id,amount,nameLocked])=>insertEntry(db,'threshold-'+id,
    {accountId:account,name:'Threshold fixture '+id,date,currency:'VND',amount,nameLocked})))

  async function create(operator:string,value:string,name='Threshold fixture',nameOperator='like',result='Threshold matched') {
    const response = await request('/rules','POST',{
      'rule[resource_type]':'transaction','rule[name]':'Exact threshold',
      'rule[conditions_attributes][0][condition_type]':'transaction_amount','rule[conditions_attributes][0][operator]':operator,
      'rule[conditions_attributes][0][value]':value,'rule[conditions_attributes][1][condition_type]':'transaction_name',
      'rule[conditions_attributes][1][operator]':nameOperator,'rule[conditions_attributes][1][value]':name,
      'rule[actions_attributes][0][action_type]':'set_transaction_name','rule[actions_attributes][0][value]':result,
    })
    expect(response.status).toBe(303)
    const confirm = response.headers.get('Location')!
    return {confirm,id:confirm.split('/')[2]}
  }
  const greater = await create('>','12.34565')
  const cases = [[greater,2],[await create('=','12.34565'),0],[await create('<','1.234565e1'),3],[await create('=','malformed'),1]] as const
  for (const [{confirm},count] of cases) {
    expect(await (await request(confirm)).text()).toContain(`>${count} transactions</span>`)
  }
  expect(groupsFor((await findRule(db,greater.id))!)[0].conditions[0].value).toBe('12.34565')
  const edit = await (await request('/rules/'+greater.id+'/edit')).text()
  expect(edit).toMatch(/value="12\.34565" type="number" step="any"/)

  async function applyRule(id:string) {
    expect((await request('/rules/'+id+'/apply','POST',{})).status).toBe(303)
    const job = await first<{id:string}>(db,"SELECT id FROM jobs WHERE kind='rule' AND ref=?",id)
    for (let step=0;step<25;step++) {
      const state = await first<{state:string}>(db,'SELECT state FROM jobs WHERE id=?',job!.id)
      if (state?.state==='complete') break
      await processJob(env,job!.id)
    }
    expect(await first(db,'SELECT state FROM jobs WHERE id=?',job!.id)).toEqual({state:'complete'})
  }
  await applyRule(greater.id)
  expect(await rows(db,`SELECT id,name,name_locked FROM entries WHERE id LIKE 'threshold-%' ORDER BY id`))
    .toEqual([...fixtures].sort(([left],[right])=>left.localeCompare(right)).map(([id,,locked])=>({
      id:'threshold-'+id,name:id==='above'?'Threshold matched':'Threshold fixture '+id,name_locked:Number(locked),
    })))

  const source = 'Existing name '+ 'x'.repeat(290)
  const replacement = 'Replacement name '+ 'y'.repeat(290)
  await insertEntry(db,'long-rule-fixture',{accountId:account,name:source,date,currency:'VND',amount:'19'}).run()
  const longRule = await create('=','19',source,'=',replacement)
  expect(await (await request(longRule.confirm)).text()).toContain('>1 transactions</span>')
  await applyRule(longRule.id)
  expect(await first(db,"SELECT name FROM entries WHERE id='long-rule-fixture'")).toEqual({name:replacement})
})

test('applies Rails AI category names and preserves an entry on a conflicting merchant website',async()=>{
  const db = env.DB
  const family = (await first<{family_id:string}>(db,'SELECT family_id FROM family_preferences WHERE id=1'))!.family_id
  const account = await saveAccount(db,{name:'AI identity fixture',type:'depository',currency:'VND'})
  const preferredCategory = await saveLabel(db,'categories',{name:'Oracle income category',classification:'income'})
  const date = await familyToday(db)
  const name = 'Business identity fixture'
  const subjects = ['ai-oracle-01','ai-oracle-02','ai-oracle-03']
  await db.batch([
    sql(db,`INSERT INTO merchants(id,name,type,source,family_id,website_url)
      VALUES ('oracle-merchant',?,'ProviderMerchant','ai',NULL,'existing.example.test')`,name),
    ...subjects.map((id)=>insertEntry(db,id,{accountId:account,domainId:id+'-txn',name:'AI identity expense',date,currency:'VND',amount:'20'})),
    sql(db,`INSERT INTO jobs(id,kind,ref,payload) VALUES ('oracle-detect','auto_detect_merchants',?,?),
      ('oracle-categorize','auto_categorize',?,?)`,family,JSON.stringify(subjects.map((id)=>id+'-txn')),family,JSON.stringify([subjects[0]+'-txn'])),
  ])
  const allocated = (id:string)=>first(db,'SELECT merchant_id,merchant_locked FROM entries WHERE id=?',id)
  const background = {...env,OPENAI_API_KEY:{get:async()=>'fixture-key'}}
  const fakeFetch = vi.fn(async(_url:string,options:RequestInit)=>{
    const payload = JSON.parse(String(options.body))
    const result = payload.text.format.name==='auto_categorize_personal_finance_transactions'
      ? {categorizations:[{transaction_id:subjects[0]+'-txn',category_name:'Oracle income category'}]}
      : {merchants:[
        {transaction_id:subjects[0]+'-txn',business_name:name,business_url:'existing.example.test'},
        {transaction_id:subjects[1]+'-txn',business_name:name,business_url:'distinct.example.test'},
        {transaction_id:subjects[2]+'-txn',business_name:'Later legitimate brand',business_url:'later.example.test'},
      ]}
    return Response.json({object:'response',status:'completed',output:[{type:'message',
      content:[{type:'output_text',text:JSON.stringify(result)}]}]})
  })
  vi.stubGlobal('fetch',fakeFetch)
  try {
    const before = (await first<{revision:number}>(db,'SELECT revision FROM ledger_revision WHERE id=1'))!.revision
    await processJob(background,'oracle-detect')
    expect(await allocated(subjects[0])).toEqual({merchant_id:'oracle-merchant',merchant_locked:1})
    expect(await allocated(subjects[1])).toEqual({merchant_id:null,merchant_locked:0})
    expect(await allocated(subjects[2])).toEqual({merchant_id:null,merchant_locked:0})
    expect(await first(db,"SELECT state,error FROM jobs WHERE id='oracle-detect'"))
      .toEqual({state:'failed',error:'An AI merchant with this name already exists with a different website.'})
    expect(await first(db,"SELECT id FROM merchants WHERE name='Later legitimate brand'")).toBeNull()
    expect(await first(db,'SELECT revision FROM ledger_revision WHERE id=1')).toEqual({revision:before+1})
    await processJob(background,'oracle-categorize')
    expect(await first(db,'SELECT category_id,category_locked FROM entries WHERE id=?',subjects[0]))
      .toEqual({category_id:preferredCategory,category_locked:1})
    expect(await rows(db,`SELECT attribute_name,enrichable_id FROM data_enrichments
      WHERE enrichable_id LIKE 'ai-oracle-%' ORDER BY attribute_name`)).toEqual([
      {attribute_name:'category_id',enrichable_id:subjects[0]+'-txn'},
      {attribute_name:'merchant_id',enrichable_id:subjects[0]+'-txn'},
    ])
    expect(fakeFetch).toHaveBeenCalledTimes(2)
  } finally {
    vi.unstubAllGlobals()
  }
})
