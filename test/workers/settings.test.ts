/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations, createExecutionContext, createMessageBatch, waitOnExecutionContext } from 'cloudflare:test'
import { beforeAll, expect, test, vi } from 'vitest'
import worker from '../../config/routes'
import { digest } from '../../app/controllers/concerns/authentication'
import type { Bindings } from '../../config/worker_types'
import { first, rows, sql, today } from '../../app/models/application_record'
import { insertEntry, saveAccount, saveLabel, saveTransaction } from '../../app/models/ledger'
import { createDraft } from '../../app/jobs/application_job'
import { saveRule } from '../../app/models/rule'

const env = workerEnv as unknown as Bindings & { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }
const app = (workerExports as unknown as { default:Fetcher }).default
const host = 'http://settings.test'
let owner:string, member:string, family:string
const web = (path:string, cookie:string)=>app.fetch(host+path,{redirect:'manual',headers:{Cookie:cookie}})
const submit = (path:string, cookie:string, method:string, body?:URLSearchParams|Record<string,unknown>) =>
  app.fetch(host+path,{method,redirect:'manual',headers:{Origin:host,Cookie:cookie,
    ...(body&&!(body instanceof URLSearchParams)?{'Accept':'application/json','Content-Type':'application/json'}:{})},
    body:body instanceof URLSearchParams?body:body?JSON.stringify(body):undefined})

async function signIn(email:string) {
  const result = await submit('/sessions','','POST',new URLSearchParams({email,password:'profile-password'}))
  expect(result.status).toBe(303)
  return result.headers.get('Set-Cookie')!.split(';')[0]
}

beforeAll(async()=>{
  await applyD1Migrations(env.DB,env.TEST_MIGRATIONS)
  const hash = await env.COMPUTE.getByName('passwords').hash('profile-password')
  await sql(env.DB,`INSERT INTO users(id,name,email,password_hash,role,onboarded_at) VALUES
    ('host-owner','Owner','owner@settings.test',?,'owner','2026-01-01'),
    ('host-member','Member','member@settings.test',?,'member','2026-01-01')`,hash,hash).run()
  family = (await first<{family_id:string}>(env.DB,'SELECT family_id FROM family_preferences WHERE id=1'))!.family_id
  owner = await signIn('owner@settings.test')
  member = await signIn('member@settings.test')
},20_000)

test('updates Rails tab preferences with PATCH and PUT without changing other sessions',async()=>{
  const session = await signIn('owner@settings.test')
  const other = await signIn('owner@settings.test')
  const hash = await digest(session.slice(session.indexOf('=')+1))
  await sql(env.DB,`UPDATE sessions SET settings=json_object('account_sidebar_tab','liability','existing','value') WHERE digest=?`,hash).run()
  const activePanel = (html:string)=>html.match(/<div data-id="([^"]+)" data-DS--tabs-target="panel">/)?.[1]
  expect(activePanel(await (await web('/',session)).text())).toBe('liability')
  expect(activePanel(await (await web('/',other)).text())).toBe('asset')

  const updated = await submit('/current_session',session,'PATCH',{current_session:{tab_key:'account_sidebar_tab',tab_value:'all'}})
  expect(updated.status).toBe(200)
  expect(await updated.text()).toBe('')
  expect(activePanel(await (await web('/',session)).text())).toBe('all')
  expect(activePanel(await (await web('/',other)).text())).toBe('asset')
  const form = new URLSearchParams({'current_session[tab_key]':'reports_tab','current_session[tab_value]':'chart'})
  expect((await submit('/current_session',session,'PUT',form)).status).toBe(200)
  expect((await submit('/current_session',session,'PATCH',{current_session:{tab_key:'reports_tab',tab_value:''}})).status).toBe(200)
  expect((await submit('/current_session',session,'PATCH',{})).status).toBe(400)
  const saved = await first<{settings:string}>(env.DB,'SELECT settings FROM sessions WHERE digest=?',hash)
  expect(JSON.parse(saved!.settings)).toEqual({account_sidebar_tab:'liability',existing:'value',
    tab_preferences:{account_sidebar_tab:'all',reports_tab:'chart'}})
})

test('uses the Rails settings layout, nested preferences forms and the saved Back location',async()=>{
  const returnTo = '/transactions?tab=test'
  const profile = await web('/settings/profile?return_to='+encodeURIComponent(returnTo),owner)
  expect(profile.status).toBe(200)
  const profileHtml = await profile.text()
  expect(profileHtml).toContain('>Account</h1>')
  expect(profileHtml).toContain('name="user[family_attributes][name]"')
  expect(profileHtml).toContain('action="/users/host-owner"')
  expect(profileHtml).toMatch(/<turbo-frame id="family_exports" src="\/family_exports" loading="lazy"/)
  expect(profileHtml).toContain('href="/users/host-owner/reset"')
  expect(profileHtml).toContain('href="/settings/members"')
  const settings = await web('/settings/preferences',owner)
  expect(settings.status).toBe(200)
  const html = await settings.text()
  expect(html).toContain('aria-label="Settings"')
  expect(html).toContain('aria-label="Adjacent settings"')
  expect(html).toMatch(/href="\/settings\/preferences" aria-current="page"/)
  expect(html).toContain('href="'+returnTo+'"')
  expect(html).toMatch(/name="user\[family_attributes\]\[currency\]"[^>]*disabled/)
  expect(html).toContain('name="user[default_period]"')
  expect(html).toContain('theme-preview-dark')
  expect(html).toContain('<option value="vi">Vietnamese (vi)</option>')
  expect(html).toContain('<option value="Asia/Bangkok">(+07:00) Hanoi</option>')
  expect(html).toContain('<option value="Asia/Ho_Chi_Minh" selected="">(+07:00) Ho Chi Minh City</option>')

  const form = new URLSearchParams({'user[redirect_to]':'preferences','user[family_attributes][id]':family,
    'user[family_attributes][name]':'Vietnam household','user[family_attributes][date_format]':'%d/%m/%Y',
    'user[family_attributes][country]':'VN','user[family_attributes][timezone]':'Asia/Bangkok',
    'user[theme]':'dark','user[default_period]':'last_90_days','user[first_name]':'  Hieu  '})
  const result = await submit('/users/host-owner',owner,'PATCH',form)
  expect(result.status).toBe(303)
  expect(result.headers.get('Location')).toMatch(/^\/settings\/preferences\?notice=/)
  expect(await first(env.DB,'SELECT name,currency,timezone,date_format,country FROM family_preferences WHERE id=1'))
    .toEqual({name:'Vietnam household',currency:'VND',timezone:'Asia/Bangkok',date_format:'%d/%m/%Y',country:'VN'})
  expect(await first(env.DB,"SELECT first_name,theme,default_period FROM users WHERE id='host-owner'"))
    .toEqual({first_name:'Hieu',theme:'dark',default_period:'last_90_days'})
  expect((await web(returnTo,owner)).status).toBe(200)
  expect(await (await web('/settings/preferences',owner)).text()).not.toContain('href="'+returnTo+'"')
  expect(await (await web('/settings/profile?return_to=https%3A%2F%2Fexample.test',owner)).text()).not.toContain('href="https://example.test"')
  expect(await (await web('/accounts',owner)).text()).toMatch(/data-ledger-updates-content="true"/)
})

test('uses the Rails email syntax for owner-provisioned members',async()=>{
  const created=await submit('/settings/members',owner,'POST',new URLSearchParams({
    name:'Local host member',email:'member@localhost',password:'simple-pass',
  }))
  expect(created.status).toBe(303)
  const local=(await first<{id:string;email:string}>(env.DB,"SELECT id,email FROM users WHERE email='member@localhost'"))!
  try {
    expect(local.email).toBe('member@localhost')
    const invalid=await submit('/settings/members',owner,'POST',new URLSearchParams({
      name:'Invalid host member',email:'member@-host.test',password:'simple-pass',
    }))
    expect(invalid.status).toBe(422)
  } finally {
    await sql(env.DB,'DELETE FROM users WHERE id=?',local.id).run()
  }
})

test('opens the original self-hosted Feedback destinations in the Settings layout',async()=>{
  expect((await web('/feedback','')).headers.get('Location')).toBe('/sessions/new')
  const response=await web('/feedback',member)
  expect(response.status).toBe(200)
  const html=await response.text()
  expect(html).toMatch(/href="\/feedback" aria-current="page"/)
  expect(html).toContain('>Feedback</h1>')
  expect(html).toContain('Leave feedback')
  for (const label of ['Write a feature request','File a bug report','Discuss Maybe with others']) expect(html).toContain(label)
  for (const url of ['https://github.com/maybe-finance/maybe/discussions/categories/feature-requests',
    'https://github.com/maybe-finance/maybe/issues/new?assignees=&amp;labels=bug&amp;template=bug_report.md&amp;title=',
    'https://link.maybe.co/discord']) {
    expect(html).toContain(`href="${url}" target="_blank" rel="noopener noreferrer"`)
  }
  expect(html).toContain('src="/github-icon.svg"')
  expect(html).toContain('src="/discord-icon.svg"')
  const narrowed='/transactions?q%5Bsearch%5D=internet'
  const menu=await (await web(narrowed,await signIn('owner@settings.test'))).text()
  expect(menu).toContain('href="/settings/profile?return_to='+encodeURIComponent(narrowed)+'"')
  expect(menu).toContain('href="https://github.com/maybe-finance/maybe/releases/tag/v0.6.0"')
  expect(menu).toMatch(/href="https:\/\/link\.maybe\.co\/discord"[^>]+>.*?Contact<\/a>/s)
})

test('preserves the Rails external Privacy and Terms redirects',async()=>{
  const privacy=await web('/privacy',owner)
  expect(privacy.status).toBe(301)
  expect(privacy.headers.get('Location')).toBe('https://maybefinance.com/privacy')
  const terms=await web('/terms',owner)
  expect(terms.status).toBe(301)
  expect(terms.headers.get('Location')).toBe('https://maybefinance.com/tos')
})

test('renders the latest public GitHub release and caches the shared content',async()=>{
  const releaseHost='http://changelog-release.test'
  const request=(cookie:string)=>worker.fetch(new Request(releaseHost+'/changelog',{headers:{Cookie:cookie}}),env,createExecutionContext())
  const fetchRelease=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
    expect(String(input)).toBe('https://api.github.com/repos/maybe-finance/maybe/releases?per_page=1')
    expect(init?.redirect).toBe('manual')
    expect(new Headers(init?.headers).get('Accept')).toBe('application/vnd.github.full+json')
    expect(new Headers(init?.headers).has('Cookie')).toBe(false)
    return Response.json([{name:'Latest release fixture',published_at:'2025-07-04T22:05:26Z',
      author:{login:'release-author',avatar_url:'https://avatars.githubusercontent.com/u/1'},
      body_html:'<h3>Updates</h3><p style="color:blue">New <em>feature</em></p><video controls src="https://private-user-images.githubusercontent.com/1/demo.mp4"></video>'}])
  })
  vi.stubGlobal('fetch',fetchRelease)
  try {
    expect((await request('')).headers.get('Location')).toBe('/sessions/new')
    expect(fetchRelease).not.toHaveBeenCalled()
    const response=await request(owner)
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Security-Policy')).toContain('media-src')
    const html=await response.text()
    expect(html).toMatch(/href="\/changelog" aria-current="page"/)
    expect(html).toContain('Latest release fixture')
    expect(html).toContain('July 04, 2025')
    expect(html).toContain('src="https://avatars.githubusercontent.com/u/1"')
    expect(html).toContain('<h3>Updates</h3><p>New <em>feature</em></p>')
    expect(html).toContain('preload="none"')
    const cached=await caches.default.match(new Request(releaseHost+'/__cache/github-release-notes'))
    expect(cached?.headers.get('Cache-Control')).toBe('public, max-age=120')
    expect(await (await request(member)).text()).toContain('Latest release fixture')
    expect(fetchRelease).toHaveBeenCalledTimes(1)
  } finally { vi.unstubAllGlobals() }
})

test('renders Rails-style fallback content when release fields or GitHub are unavailable',async()=>{
  const request=(host:string)=>worker.fetch(new Request(`http://${host}/changelog`,{headers:{Cookie:owner}}),env,createExecutionContext())
  vi.stubGlobal('fetch',vi.fn()
    .mockResolvedValueOnce(new Response(null,{status:503}))
    .mockResolvedValueOnce(Response.json([{name:'A release with missing fields',author:{login:'maybe-finance'}}])))
  try {
    const fallback=await request('changelog-offline.test')
    expect(fallback.status).toBe(200)
    const unavailable=await fallback.text()
    expect(unavailable).toContain('Release notes unavailable')
    expect(unavailable).toContain('href="https://github.com/maybe-finance/maybe/releases"')
    const partial=await request('changelog-partial.test')
    expect(partial.status).toBe(200)
    const html=await partial.text()
    expect(html).toContain('A release with missing fields')
    expect(html).toContain('Date unavailable')
    expect(html).toContain('No release notes available')
  } finally { vi.unstubAllGlobals() }
})

test('applies only permitted household and user fields and validates them atomically',async()=>{
  const memberProfile = await (await web('/settings/profile',member)).text()
  expect(memberProfile).toMatch(/name="user\[family_attributes\]\[name\]"[^>]*disabled/)
  expect(memberProfile).not.toContain('href="/users/host-member/reset"')
  expect((await submit('/users/host-owner',member,'PATCH',{user:{first_name:'Unrelated'}})).status).toBe(404)
  const updated = await submit('/users/host-member',member,'PATCH',{user:{show_sidebar:false,
    family_attributes:{id:family,name:'Forbidden change',currency:'USD',timezone:'Asia/Ho_Chi_Minh'}}})
  expect(updated.status).toBe(200)
  expect(await first(env.DB,'SELECT name,currency,timezone FROM family_preferences WHERE id=1'))
    .toEqual({name:'Vietnam household',currency:'VND',timezone:'Asia/Ho_Chi_Minh'})
  expect(await first(env.DB,"SELECT show_sidebar FROM users WHERE id='host-member'")).toEqual({show_sidebar:0})
  const invalid = await submit('/users/host-owner',owner,'PATCH',{user:{first_name:'Should not save',
    family_attributes:{id:family,timezone:'Invalid/Zone'}}})
  expect(invalid.status).toBe(422)
  expect(await first(env.DB,"SELECT first_name FROM users WHERE id='host-owner'")).toEqual({first_name:'Hieu'})
})

test('persists the Rails locale per household and refreshes dates in web and Turbo responses',async()=>{
  const db = env.DB
  const account = await saveAccount(db,{name:'Localized activity',type:'depository',currency:'VND',opening_date:'2025-12-01'})
  const entry = await saveTransaction(db,{account_id:account,date:'2025-12-03',name:'Localized transaction',amount:'219000',nature:'expense'})
  const sparklinePath = '/accounts/'+account+'/sparkline'
  const localeFields = (locale:string)=>new URLSearchParams({'user[redirect_to]':'preferences',
    'user[family_attributes][id]':family,'user[family_attributes][locale]':locale})

  try {
    const english = await web(sparklinePath,owner)
    expect(english.status).toBe(200)
    expect(english.headers.get('ETag')).toBeTruthy()
    expect((await submit('/users/host-owner',owner,'PATCH',localeFields('vi'))).status).toBe(303)
    expect(await first(db,'SELECT locale FROM family_preferences WHERE id=1')).toEqual({locale:'vi'})
    expect(await (await web('/settings/preferences',member)).text()).toMatch(/<option value="vi" selected(?:="")?>Vietnamese \(vi\)<\/option>/)

    const dateLabel = '03 Tháng mười hai, 2025'
    expect(await (await web('/transactions',member)).text()).toContain(dateLabel)
    const activity = await app.fetch(host+'/accounts/'+account,{headers:{Cookie:member,'Turbo-Frame':'entries_account_'+account}})
    expect(await activity.text()).toContain(dateLabel)
    const drawer = await app.fetch(host+'/transactions/'+entry,{headers:{Cookie:member,'Turbo-Frame':'drawer'}})
    expect(await drawer.text()).toContain(dateLabel)
    const current = await app.fetch(host+sparklinePath,{headers:{Cookie:owner,'If-None-Match':english.headers.get('ETag')!}})
    expect(current.status).toBe(200)
    expect(current.headers.get('ETag')).not.toBe(english.headers.get('ETag'))
    expect(await current.text()).toMatch(/date_formatted&quot;:&quot;\d{2} Tháng /)
    expect((await submit('/users/host-owner',owner,'PATCH',localeFields('bad-locale'))).status).toBe(422)
    expect(await first(db,'SELECT locale FROM family_preferences WHERE id=1')).toEqual({locale:'vi'})
  } finally {
    await submit('/users/host-owner',owner,'PATCH',localeFields('en'))
    await sql(db,'DELETE FROM accounts WHERE id=?',account).run()
  }
})

test('clears derived cache and queues an owner-only reset within its household',async()=>{
  const db = env.DB
  const account = await saveAccount(db,{name:'Household reset fixture',type:'depository',currency:'VND'})
  const foreignAccount = crypto.randomUUID()
  await sql(db,"INSERT INTO accounts(id,name,type,classification,currency,opening_balance,opening_date,family_id) VALUES (?,?, 'depository','asset','VND','0','2026-01-01','different-family')",
    foreignAccount,'Foreign account').run()
  const category = await saveLabel(db,'categories',{name:'Reset fixture category',classification:'expense'})
  const merchant = await saveLabel(db,'merchants',{name:'Reset fixture merchant'})
  const tag = await saveLabel(db,'tags',{name:'Reset fixture tag'})
  const rule = await saveRule(db,{name:'Rule preserved like Rails',action_kind_0:'rename',action_value_0_rename:'New name'})
  const id = crypto.randomUUID()
  const importId = await createDraft(db,'host-owner',{filename:'reset.csv',headers:['date','amount'],kind:'transactions',accountId:account})
  await db.batch([
    insertEntry(db,id,{accountId:account,date:today(),name:'Reset transaction',amount:'75',currency:'VND',category,merchant}),
    sql(db,'INSERT INTO entry_tags(entry_id,tag_id) VALUES (?,?)',id,tag),
    sql(db,"INSERT INTO snapshots(id,revision,data) VALUES ('1900-01-01',1,'{}')"),
    sql(db,"INSERT INTO exchange_rates(from_currency,to_currency,date,rate) VALUES ('USD','VND','2026-01-01','25000')"),
  ])

  const hosting = await web('/settings/hosting',owner)
  expect(hosting.status).toBe(200)
  expect(await hosting.text()).toContain('href="/settings/hosting/clear_cache"')
  expect(await (await web('/settings/hosting',member)).text()).not.toContain('href="/settings/hosting/clear_cache"')
  const clearDenied = await submit('/settings/hosting/clear_cache',member,'DELETE')
  expect(clearDenied.status).toBe(303)
  expect(clearDenied.headers.get('Location')).toMatch(/^\/settings\/hosting\?alert=/)
  expect(await (await web(clearDenied.headers.get('Location')!,member)).text()).toContain('role="alert"')
  const resetDenied = await submit('/users/host-member/reset',member,'DELETE')
  expect(resetDenied.status).toBe(303)
  expect(resetDenied.headers.get('Location')).toMatch(/^\/settings\/profile\?alert=/)

  async function deliver(kind:string) {
    const jobs = await rows<{id:string}>(db,`SELECT id FROM jobs WHERE ref=? AND kind='rebuild'
      AND json_extract(payload,'$.kind')=? AND state='pending'`,family,kind)
    expect(jobs).toHaveLength(1)
    const [job] = jobs
    const ctx = createExecutionContext()
    await worker.queue(createMessageBatch('ifinance-jobs',[{id:job.id,timestamp:new Date(),attempts:1,body:{id:job.id}}]),env,ctx)
    await waitOnExecutionContext(ctx)
    expect(await first(db,'SELECT state FROM jobs WHERE id=?',job.id)).toEqual({state:'complete'})
  }

  for (let index=0;index<2;index++)
    expect((await submit('/settings/hosting/clear_cache',owner,'DELETE')).status).toBe(303)
  await deliver('data_cache_clear')
  expect(await first(db,"SELECT id FROM snapshots WHERE id='1900-01-01'")).toBeNull()
  expect(await first(db,'SELECT id FROM accounts WHERE id=?',account)).toEqual({id:account})
  expect(await first(db,"SELECT rate FROM exchange_rates WHERE from_currency='USD' AND to_currency='VND'")).toEqual({rate:'25000'})
  expect((await submit('/users/host-owner/reset',owner,'DELETE')).headers.get('Location')).toMatch(/^\/settings\/profile\?notice=/)
  await deliver('family_reset')
  for (const [table,key] of [['accounts',account],['entries',id],['categories',category],['merchants',merchant],['tags',tag],['imports',importId]])
    expect(await first(db,`SELECT id FROM ${table} WHERE id=?`,key)).toBeNull()
  expect(await first(db,'SELECT id FROM accounts WHERE id=?',foreignAccount)).toEqual({id:foreignAccount})
  expect(await first(db,'SELECT id FROM rules WHERE id=?',rule)).toEqual({id:rule})
  expect(await first(db,"SELECT name FROM family_preferences WHERE id=1")).toEqual({name:'Vietnam household'})
  expect((await web('/settings/profile',owner)).status).toBe(200)
  expect((await web('/settings/profile',member)).status).toBe(200)
  expect((await submit('/users/host-owner',member,'DELETE')).status).toBe(403)
  expect((await submit('/users/host-member',member,'DELETE')).headers.get('Location')).toMatch(/^\/\?notice=/)
  expect(await first(db,"SELECT active FROM users WHERE id='host-member'")).toEqual({active:0})
  expect((await web('/settings/profile',member)).headers.get('Location')).toBe('/sessions/new')
})
