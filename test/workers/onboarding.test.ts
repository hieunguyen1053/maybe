/// <reference types="@cloudflare/vitest-plugin/types" />
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { expect, test } from 'vitest'
import { first, sql } from '../../app/models/application_record'
import { formatMoney } from '../../lib/money'
import type { Bindings } from '../../config/worker_types'

const env = workerEnv as unknown as Bindings & {TEST_MIGRATIONS:Parameters<typeof applyD1Migrations>[1]}
const app = (workerExports as unknown as {default:Fetcher}).default
const origin = 'http://onboarding.test'

test('completes the Rails wizard through nested user forms and gives provisioned members a profile-only flow',async()=>{
  const db = env.DB
  await applyD1Migrations(db,env.TEST_MIGRATIONS)
  const password = 'wizard-password'
  const hash = await env.COMPUTE.getByName('passwords').hash(password)
  await sql(db,"INSERT INTO users(id,email,name,password_hash,role) VALUES ('wizard-owner','owner@onboarding.test','New Owner',?,'owner')",hash).run()
  const family = (await first<{family_id:string}>(db,'SELECT family_id FROM family_preferences WHERE id=1'))!.family_id
  const request = (path:string,cookie='',method='GET',body?:FormData|URLSearchParams)=>app.fetch(origin+path,{
    method,redirect:'manual',headers:{Origin:origin,Cookie:cookie},body,
  })
  const patch = (cookie:string,fields:Record<string,string>)=>request('/users/wizard-owner',cookie,'PATCH',new URLSearchParams(fields))
  async function signIn(email:string) {
    const response = await request('/sessions','','POST',new URLSearchParams({email,password}))
    expect(response.status).toBe(303)
    return response.headers.get('Set-Cookie')!.split(';')[0]
  }

  expect((await request('/onboarding')).headers.get('Location')).toBe('/sessions/new')
  expect((await request('/registration/new')).status).toBe(404)
  const owner = await signIn('owner@onboarding.test')
  expect((await request('/',owner)).headers.get('Location')).toBe('/onboarding')
  expect((await request('/settings/profile',owner)).status).toBe(200)
  const setup = await (await request('/onboarding',owner)).text()
  expect(setup).toContain('set up your account</h1>')
  expect(setup).toContain('aria-label="Onboarding"')
  expect(setup).toMatch(/href="\/onboarding" aria-current="step"/)
  expect(setup).toContain('name="user[profile_image]"')
  expect(setup).toContain('name="user[family_attributes][name]"')
  expect(setup).not.toContain('data-controller="app-layout')
  expect(setup).toContain('Sign out')

  const profile = new FormData()
  const image = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WlRSV4AAAAASUVORK5CYII=','base64'))
  for (const [key,value] of Object.entries({'user[first_name]':'Hieu','user[last_name]':'Nguyen','user[redirect_to]':'onboarding_preferences',
    'user[family_attributes][name]':'Vietnam household','user[family_attributes][country]':'VN','user[family_attributes][id]':family}))
    profile.set(key,value)
  profile.set('user[profile_image]',new File([image],'profile.png',{type:'image/png'}))
  expect((await request('/users/wizard-owner',owner,'PATCH',profile)).headers.get('Location')).toBe('/onboarding/preferences')
  const avatar = await request('/settings/avatar/wizard-owner',owner)
  expect(avatar.headers.get('Content-Type')).toBe('image/png')
  expect(new Uint8Array(await avatar.arrayBuffer())).toEqual(image)

  const preferences = await (await request('/onboarding/preferences',owner)).text()
  expect(preferences).toContain(formatMoney('2325.25','VND'))
  expect(preferences).toContain('id="previewChart"')
  expect(preferences).toContain('data-controller="time-series-chart"')
  expect(preferences).toMatch(/href="\/onboarding\/preferences" aria-current="step"/)
  const preview = await (await request('/onboarding/preferences?locale=vi&currency=USD&date_format=%25d%2F%25m%2F%25Y&theme=dark',owner)).text()
  expect(preview).toContain(formatMoney('2325.25','USD'))
  expect(preview).toContain('as of 23/10/2024')
  expect(preview).toContain('<html lang="en" data-theme="dark"')
  expect(preview).toMatch(/<option value="vi" selected(?:="")?>Vietnamese \(vi\)<\/option>/)
  expect(await first(db,'SELECT currency,date_format,locale FROM family_preferences WHERE id=1')).toEqual({currency:'VND',date_format:'%m-%d-%Y',locale:'en'})
  expect(await first(db,"SELECT theme,set_onboarding_preferences_at FROM users WHERE id='wizard-owner'"))
    .toEqual({theme:'system',set_onboarding_preferences_at:null})

  const basePreferences = {'user[redirect_to]':'goals','user[set_onboarding_preferences_at]':'1','user[theme]':'dark',
    'user[family_attributes][locale]':'vi','user[family_attributes][date_format]':'%d/%m/%Y'}
  expect((await patch(owner,{...basePreferences,'user[family_attributes][currency]':'invalid'})).status).toBe(422)
  expect((await patch(owner,{...basePreferences,'user[family_attributes][currency]':'VND'})).headers.get('Location')).toBe('/onboarding/goals')
  expect(await first(db,'SELECT locale FROM family_preferences WHERE id=1')).toEqual({locale:'vi'})
  expect(await first(db,"SELECT theme,set_onboarding_preferences_at,onboarded_at FROM users WHERE id='wizard-owner'"))
    .toEqual({theme:'dark',set_onboarding_preferences_at:expect.any(String),onboarded_at:null})
  const goalsPage = await (await request('/onboarding/goals',owner)).text()
  expect(goalsPage).toContain('name="user[goals][]"')
  expect(goalsPage).toMatch(/href="\/onboarding\/goals" aria-current="step"/)
  const markers = {'user[redirect_to]':'home','user[set_onboarding_goals_at]':'1','user[onboarded_at]':'1'}
  expect((await patch(owner,{...markers,'user[goals][]':'unknown'})).status).toBe(422)
  expect((await request('/',owner)).headers.get('Location')).toBe('/onboarding')
  const goals = new URLSearchParams(markers)
  goals.append('user[goals][]','cashflow')
  goals.append('user[goals][]','investments')
  expect((await request('/users/wizard-owner',owner,'PATCH',goals)).headers.get('Location')).toBe('/')
  expect(await first(db,"SELECT goals,set_onboarding_goals_at,onboarded_at FROM users WHERE id='wizard-owner'"))
    .toEqual({goals:'["cashflow","investments"]',set_onboarding_goals_at:expect.any(String),onboarded_at:expect.any(String)})
  expect((await request('/',owner)).status).toBe(200)

  const created = await request('/settings/members',owner,'POST',new URLSearchParams({name:'New Member',email:'member@onboarding.test',password}))
  expect(created.status).toBe(303)
  const member = await signIn('member@onboarding.test')
  const memberUser = (await first<{id:string}>(db,"SELECT id FROM users WHERE email='member@onboarding.test'"))!
  const setupMember = await (await request('/onboarding',member)).text()
  expect(setupMember).toContain('name="user[onboarded_at]"')
  expect(setupMember).not.toContain('name="user[family_attributes][name]"')
  expect((await request('/onboarding/preferences',member)).headers.get('Location')).toBe('/onboarding')
  const memberProfile = new URLSearchParams({'user[onboarded_at]':'1','user[redirect_to]':'home','user[first_name]':'Minh',
    'user[last_name]':'Nguyen','user[family_attributes][date_format]':'%Y-%m-%d','user[family_attributes][currency]':'USD'})
  expect((await request('/users/'+memberUser.id,member,'PATCH',memberProfile)).headers.get('Location')).toBe('/')
  expect(await first(db,'SELECT name,currency,date_format FROM family_preferences WHERE id=1'))
    .toEqual({name:'Vietnam household',currency:'VND',date_format:'%d/%m/%Y'})
  expect(await first(db,'SELECT onboarded_at,goals,set_onboarding_preferences_at FROM users WHERE id=?',memberUser.id))
    .toEqual({onboarded_at:expect.any(String),goals:'[]',set_onboarding_preferences_at:null})
  expect((await request('/',member)).status).toBe(200)
},30_000)
