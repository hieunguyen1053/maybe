/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv } from 'cloudflare:workers'
import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, expect, test } from 'vitest'
import { first, sql } from '../../app/models/application_record'
import { familyExportMessage, processFamilyExport } from '../../app/jobs/family_data_export_job'
import worker from '../../config/routes'
import type { Bindings } from '../../config/worker_types'

const env = workerEnv as unknown as Bindings&{TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const origin = 'http://admin-tools.test'
const noDisplay:Bindings = {...env,API_KEY_ENCRYPTION_KEY:undefined}
let owner:string, member:string

async function request(path:string,cookie:string,options:RequestInit={},bindings=env as Bindings) {
  const ctx = createExecutionContext()
  const input = new Request(origin+path,{redirect:'manual',...options,headers:{Origin:origin,Cookie:cookie,...options.headers}})
  const response = await worker.fetch(input as Parameters<typeof worker.fetch>[0],bindings,ctx)
  await waitOnExecutionContext(ctx)
  return response
}

async function signIn(email:string) {
  const response = await request('/sessions','',{method:'POST',body:new URLSearchParams({email,password:'fixture-password'})})
  expect(response.status).toBe(303)
  return response.headers.get('Set-Cookie')!.split(';')[0]
}

beforeAll(async()=>{
  await applyD1Migrations(env.DB,env.TEST_MIGRATIONS)
  const hash=await env.COMPUTE.getByName('passwords').hash('fixture-password')
  await sql(env.DB,`INSERT INTO users(id,email,name,password_hash,role,onboarded_at) VALUES
    ('tools-owner','owner@admin-tools.test','Owner',?,'owner','2026-01-01'),
    ('tools-member','member@admin-tools.test','Member',?,'member','2026-01-01')`,hash,hash).run()
  owner=await signIn('owner@admin-tools.test')
  member=await signIn('member@admin-tools.test')
},20_000)

test('renders Rails export states in a profile frame, with local activity time and a stable ZIP filename',async()=>{
  const db=env.DB
  expect((await request('/family_exports',member)).headers.get('Location')).toMatch(/^\/\?alert=Access\+denied/)
  const modal = await request('/family_exports/new',owner,{headers:{'Turbo-Frame':'modal'}})
  expect(await modal.text()).toContain('Transaction history')
  const submitted = await request('/family_exports',owner,{method:'POST',headers:{Accept:'text/vnd.turbo-stream.html'}})
  expect(submitted.status).toBe(200)
  expect(submitted.headers.get('Content-Type')).toContain('text/vnd.turbo-stream.html')
  expect(await submitted.text()).toMatch(/turbo-stream action="redirect" target="\/settings\/profile\?notice=/)
  const {id}=(await first<{id:string}>(db,"SELECT id FROM family_exports WHERE owner_id='tools-owner'"))!
  await sql(db,"UPDATE family_exports SET created_at='2024-12-31T18:05:06Z' WHERE id=?",id).run()
  const listing = await request('/family_exports',owner,{headers:{'Turbo-Frame':'family_exports'}})
  const pending=await listing.text()
  expect(pending).toMatch(/^<turbo-frame id="family_exports"/)
  expect(pending).toContain('January 01, 2025 at 01:05 AM')
  expect(pending).toContain('ifinance_export_20241231_180506.zip')
  expect(pending).toContain('Exporting...')
  expect(pending).toContain('data-refresh-page-frame-value="true"')
  expect((await request('/family_exports/'+id+'/download',owner)).headers.get('Location')).toMatch(/^\/settings\/profile\?alert=/)
  expect((await request('/family_exports/missing/download',owner)).status).toBe(404)
  await processFamilyExport(env,familyExportMessage(id))
  const completed = await (await request('/family_exports',owner)).text()
  expect(completed).toContain('href="/family_exports/'+id+'/download"')
  expect(completed).not.toContain('data-refresh-page-frame-value')
  const archive = await request('/family_exports/'+id+'/download',owner)
  expect(archive.headers.get('Content-Disposition')).toBe('attachment; filename="ifinance_export_20241231_180506.zip"')
  const bytes = new Uint8Array(await archive.arrayBuffer())
  expect(bytes.subarray(0,4)).toEqual(Uint8Array.of(80,75,3,4))
})

test('consumes the unsealed API key only once and discards a replaced key from an older session',async()=>{
  const path='/settings/api_key'
  async function createKey(cookie:string,name:string) {
    const response=await request(path,cookie,{method:'POST',body:new URLSearchParams({'api_key[name]':name,'api_key[scopes]':'read'})},noDisplay)
    expect(response.status).toBe(303)
  }
  await createKey(owner,'One-time fixture')
  const [a,b]=await Promise.all([request(path,owner,{},noDisplay),request(path,owner,{},noDisplay)])
  const responses=await Promise.all([a.text(),b.text()])
  expect(responses.map((html)=>html.includes('id="api-key-display"')).filter(Boolean)).toHaveLength(1)
  expect(responses.every((html)=>html.includes('Revoke Key'))).toBe(true)

  const alternate=await signIn('owner@admin-tools.test')
  await createKey(owner,'Replaced one-time fixture')
  await createKey(alternate,'Latest one-time fixture')
  await sql(env.DB,"UPDATE api_keys SET created_at='2024-12-31T18:05:06Z',last_used_at='2025-01-01T17:00:00Z' WHERE revoked_at IS NULL").run()
  const old=await (await request(path,owner,{},noDisplay)).text()
  expect(old).toContain('Latest one-time fixture')
  expect(old).not.toContain('id="api-key-display"')
  const active=await (await request(path,alternate,{},noDisplay)).text()
  expect(active).toContain('id="api-key-display"')
  expect(active).toContain('January 01, 2025 at 01:05 AM')
  expect(active).toContain('January 02, 2025 at 12:00 AM')
  expect(active).toContain('data-turbo-temporary')
})
