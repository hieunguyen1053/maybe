import { Hono } from 'hono'
import {
  createApiKey, createMember, createOAuthClient, newMfaSetup, oauthApplication, ownerOnly, updateOAuthClient,
  resetMember, deactivateMember, revoke, changePassword, authorizeClient, issueCode, clearMfa, enablePendingMfa,
  decryptApiKeyDisplay, emailAddress,
} from '../concerns/authentication'
import { first, InputError, optional, required, rows, sql } from '../../models/application_record'
import { form, redirect, render, stringForm } from '../application_controller'
import type { Environment, User } from '../../../config/worker_types'
import { Empty, Field, Heading, Notice, Panel, PostButton, Select } from '../../views/layouts/application'
import { csvDateFormats } from '../../jobs/application_job'
import { periods } from '../../models/period'
import { countries } from '../../models/countries'
import { ApplicationsIndex, type OAuthApplication } from '../../views/doorkeeper/applications/index'
import { ApplicationForm } from '../../views/doorkeeper/applications/form'
import { ApplicationShow } from '../../views/doorkeeper/applications/show'
import { AuthorizedApplicationsIndex, type AuthorizedOAuthApplication } from '../../views/doorkeeper/authorized_applications/index'

export const settingsWeb = new Hono<Environment>()

settingsWeb.get('/settings/profile', (c) => {
  const user = c.get('user')
  const [legacyFirst,...legacyLast]=user.name.split(/\s+/)
  return render(c, 'Settings', <>
    <Heading title="Settings">
      <a class="button-secondary" href="/settings/preferences">Preferences</a>
      <a class="button-secondary" href="/settings/security">Security and API</a>
      {user.role === 'owner' && <a class="button-secondary" href="/settings/members">Members</a>}
      {user.role === 'owner' && <a class="button-secondary" href="/family_exports">Export data</a>}
    </Heading>
    <Panel title="Profile"><form method="post" action="/settings/profile" class="grid max-w-md gap-3">
      <Field name="first_name" label="First name" value={user.first_name??legacyFirst} />
      <Field name="last_name" label="Last name" value={user.last_name??legacyLast.join(' ')} />
      <Field name="email" label="Email" type="email" autocomplete="email" value={user.email} required />
      <div><button class="button">Save profile</button></div>
    </form></Panel>
    <Panel title="Profile photo"><div class="flex flex-wrap items-start gap-4">
      <img class="h-16 w-16 rounded-full object-cover" src={`/settings/avatar/${user.id}`} width="64" height="64" alt="Profile photo" />
      <form class="grid gap-3" data-controller="avatar-upload" data-action="submit->avatar-upload#upload">
        <Field label="Choose photo" name="avatar" type="file" accept="image/jpeg,image/png,image/webp" required />
        <div><button class="button-secondary">Upload photo</button></div>
        <p class="text-sm text-secondary" data-avatar-upload-target="status" role="status"></p>
      </form><PostButton action="/settings/avatar/delete" danger>Remove photo</PostButton>
    </div></Panel>
    <a class="button-secondary" href="/password/edit">Change password</a>
  </>)
})
settingsWeb.get('/settings/preferences',async(c)=>{
  const [family,user]=await Promise.all([
    first<{name:string;currency:string;locale:string;timezone:string;date_format:string;country:string}>(c.env.DB,'SELECT * FROM family_preferences WHERE id=1'),
    first<{theme:string;default_period:string}>(c.env.DB,'SELECT theme,default_period FROM users WHERE id=?',c.get('user').id),
  ])
  const timeZones=[...new Set([...Intl.supportedValuesOf('timeZone'),family?.timezone??'Asia/Ho_Chi_Minh'])].sort()
  return render(c,'Preferences',<>
    <Heading title="Preferences"><a class="button-secondary" href="/settings/profile">Back to Settings</a></Heading>
    <Panel title="Household preferences"><form method="post" action="/settings/preferences" class="grid max-w-xl gap-3 sm:grid-cols-2">
      <Field name="name" label="Household name" value={family?.name ?? 'My Household'} required disabled={c.get('user').role!=='owner'} />
      <label class="grid gap-1.5"><span class="text-sm font-medium">Base currency</span><input value={family?.currency ?? 'VND'} disabled /></label>
      <Select name="date_format" label="Date format" selected={family?.date_format ?? '%m-%d-%Y'} options={csvDateFormats.map(([label,value])=>({value,label}))} />
      <Select name="country" label="Country" selected={family?.country ?? 'VN'} options={countries.map(({value,label})=>({value,label}))} />
      <Select name="timezone" label="Time zone" selected={family?.timezone??'Asia/Ho_Chi_Minh'}
        options={timeZones.map((value)=>({value,label:value.replaceAll('_',' ')}))} />
      <Select name="locale" label="Language" selected={family?.locale ?? 'en'} options={[{value:'en',label:'English'}]} />
      <div><button class="button">Save household preferences</button></div>
    </form></Panel>
    <Panel title="Your preferences"><form method="post" action="/settings/preferences" class="grid max-w-xl gap-3 sm:grid-cols-2">
      <Select name="theme" label="Color theme" selected={user?.theme ?? 'system'} options={[
        {value:'system',label:'System'},{value:'light',label:'Light'},{value:'dark',label:'Dark'},
      ]} />
      <Select name="default_period" label="Default dashboard period" selected={user?.default_period ?? 'last_30_days'}
        options={Object.entries(periods).map(([value,[label]])=>({value,label}))} />
      <div><button class="button">Save your preferences</button></div>
    </form></Panel>
  </>)
})
settingsWeb.post('/settings/preferences',async(c)=>{
  const data=await form(c)
  const user=c.get('user')
  const updateName=user.role==='owner'&&typeof data.name==='string'
  if(updateName || typeof data.date_format==='string' || typeof data.locale==='string' || typeof data.timezone==='string' || typeof data.country==='string') {
    const family=await first<{name:string;date_format:string;locale:string;timezone:string;country:string}>(c.env.DB,'SELECT name,date_format,locale,timezone,country FROM family_preferences WHERE id=1')
    const format=typeof data.date_format==='string' ? data.date_format : family?.date_format ?? '%m-%d-%Y'
    if(!csvDateFormats.some(([,value])=>value===format)) throw new InputError('Select a valid date format.')
    const locale=typeof data.locale==='string' ? data.locale : family?.locale ?? 'en'
    if(locale!=='en') throw new InputError('Only English is currently available.')
    const timezone=typeof data.timezone==='string'?required(data.timezone,'Time zone',100):family?.timezone??'Asia/Ho_Chi_Minh'
    try { new Intl.DateTimeFormat('en',{timeZone:timezone}) } catch { throw new InputError('Select a valid time zone.') }
    const country=typeof data.country==='string'?required(data.country,'Country',2).toUpperCase():family?.country??'VN'
    if(!countries.some((item)=>item.value===country)) throw new InputError('Select a valid country.')
    await sql(c.env.DB,`UPDATE family_preferences SET name=?,locale=?,date_format=?,timezone=?,country=? WHERE id=1`,
      updateName?required(data.name,'Household name',120):family?.name ?? 'My Household',
      locale,format,timezone,country).run()
  }
  const theme=data.theme==='light'||data.theme==='dark' ? data.theme : data.theme==='system' ? 'system' : undefined
  const defaultPeriod=typeof data.default_period==='string'&&Object.hasOwn(periods,data.default_period) ? data.default_period : undefined
  if(theme) await sql(c.env.DB,'UPDATE users SET theme=? WHERE id=?',theme,user.id).run()
  if(defaultPeriod) await sql(c.env.DB,'UPDATE users SET default_period=? WHERE id=?',defaultPeriod,user.id).run()
  return redirect(c,'/settings/preferences','Preferences saved.')
})
settingsWeb.post('/settings/profile', async (c) => {
  const data = await form(c)
  const user=c.get('user')
  const email=emailAddress(data.email??user.email)
  if(await first(c.env.DB,'SELECT id FROM users WHERE email=? COLLATE NOCASE AND id<>?',email,user.id))
    throw new InputError('An account already uses this email.',409)
  let firstName=typeof data.first_name==='string'?optional(data.first_name,'First name',120):user.first_name??null
  let lastName=typeof data.last_name==='string'?optional(data.last_name,'Last name',120):user.last_name??null
  if(typeof data.name==='string'&&data.first_name===undefined&&data.last_name===undefined) {
    const [legacyFirst,...legacyLast]=required(data.name,'Name',120).split(/\s+/)
    firstName=legacyFirst;lastName=legacyLast.join(' ')||null
  }
  const name=[firstName,lastName].filter((part):part is string=>Boolean(part)).join(' ')||email
  await sql(c.env.DB, 'UPDATE users SET name=?,first_name=?,last_name=?,email=? WHERE id=?',name,firstName,lastName,email,user.id).run()
  return redirect(c, '/settings/profile', 'Profile saved.')
})
settingsWeb.get('/password/edit',(c)=>render(c,'Change password',<>
  <Heading title="Change password"><a class="button-secondary" href="/settings/profile">Back to Settings</a></Heading>
  <Panel><form method="post" action="/password" class="grid max-w-md gap-3">
    <input type="hidden" name="_method" value="patch" />
    <Field name="user[password_challenge]" label="Current password" type="password" autocomplete="current-password" required />
    <Field name="user[password]" label="New password" type="password" autocomplete="new-password" minLength={8} required />
    <Field name="user[password_confirmation]" label="Confirm new password" type="password" autocomplete="new-password" minLength={8} required />
    <div><button class="button">Update password</button></div>
  </form></Panel>
</>))
settingsWeb.on(['PUT','PATCH','POST'],'/password',async(c)=>{
  const data=await form(c)
  const password=data['user[password]']
  const confirmation=data['user[password_confirmation]']
  if(typeof confirmation==='string'&&confirmation!==password) throw new InputError('Password confirmation does not match.')
  await changePassword(c.env,c.get('user'),{
    current_password:data['user[password_challenge]'],password,
  })
  return redirect(c,'/','Password updated.')
})

function matchImage(data: Uint8Array, mime: string) {
  const signature = (bytes: number[], offset = 0) => bytes.every((byte, index) => data[index + offset] === byte)
  if (mime === 'image/jpeg') return signature([255, 216, 255])
  if (mime === 'image/png') return signature([137, 80, 78, 71, 13, 10, 26, 10])
  return mime === 'image/webp' && signature([82, 73, 70, 70]) && signature([87, 69, 66, 80], 8)
}

settingsWeb.get('/settings/avatar/:id', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const file = await first<{ mime: string; contents: number[] }>(db, 'SELECT mime,contents FROM avatars WHERE user_id=?', id)
  c.header('Cache-Control', 'private, no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  if (file) return c.body(Uint8Array.from(file.contents), 200, { 'Content-Type': file.mime })
  const user = await first<{ name: string;email:string;first_name:string|null;last_name:string|null }>(db,
    'SELECT name,email,first_name,last_name FROM users WHERE id=?', id)
  if (!user) return c.notFound()
  const letters = (user.first_name&&user.last_name
    ? Array.from(user.first_name)[0]+Array.from(user.last_name)[0]
    : Array.from(user.first_name??user.name??user.email)[0]??'U').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '')
  return c.body(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" fill="#e5edfb"/><text x="48" y="59" text-anchor="middle" font-size="29" fill="#264985" font-family="sans-serif">${letters}</text></svg>`, 200, {
    'Content-Type': 'image/svg+xml; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; sandbox",
  })
})
settingsWeb.post('/settings/avatar', async (c) => {
  const mime = c.req.header('content-type') ?? ''
  if (Number(c.req.header('content-length') ?? 0) > 307200) throw new InputError('Image must be smaller than 300 KB.', 413)
  const file = await c.req.arrayBuffer()
  if (file.byteLength > 307200) throw new InputError('Image must be smaller than 300 KB.', 413)
  if (!matchImage(new Uint8Array(file), mime)) throw new InputError('Choose a JPEG, PNG, or WebP image.')
  await sql(c.env.DB, `INSERT INTO avatars(user_id,mime,contents) VALUES (?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET mime=excluded.mime,contents=excluded.contents`, c.get('user').id, mime, file).run()
  return c.json({ ok: true })
})
settingsWeb.post('/settings/avatar/delete', async (c) => {
  await sql(c.env.DB, 'DELETE FROM avatars WHERE user_id=?', c.get('user').id).run()
  return redirect(c, '/settings/profile')
})

settingsWeb.get('/settings/members', ownerOnly, async (c) => {
  const members = await rows<User>(c.env.DB, "SELECT id,email,name,role,active FROM users WHERE role='member' AND active=1 ORDER BY name")
  return render(c, 'Members', <>
    <Heading title="Members" />
    <Panel title="Create account"><form method="post" action="/settings/members" class="grid gap-3 sm:grid-cols-2">
      <Field name="name" label="Name" required /><Field name="email" label="Email" type="email" required />
      <Field name="password" label="Password" type="password" autocomplete="new-password" minLength={8} required />
      <button class="button self-end">Create account</button>
    </form></Panel>
    <Panel title="Family members">
      {members.length ? <ul class="divide-y divide-gray-200">{members.map((member) => <li class="py-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div><h3>{member.name}</h3><p class="text-sm text-secondary">{member.email}</p></div>
          <details><summary class="link">Reset password</summary>
            <form method="post" action={`/users/${member.id}/reset`} class="mt-3 grid gap-3">
              <input type="hidden" name="_method" value="delete" />
              <Field name="password" label="New password" type="password" autocomplete="new-password" minLength={8} required />
              <button class="button-secondary">Reset password</button>
            </form>
          </details>
          <a class="rounded-lg px-3 py-2 text-red-600 text-sm border border-secondary" href={`/users/${member.id}`}
            data-turbo-method="delete" data-turbo-confirm={JSON.stringify({title:'Remove member?',body:'This deactivates the member and revokes their active sessions and API credentials.',confirmText:'Remove member',variant:'destructive'})}>Remove member</a>
        </div>
      </li>)}</ul> : <Empty>No family members have been added.</Empty>}
    </Panel>
  </>)
})
settingsWeb.post('/settings/members', ownerOnly, async (c) => {
  await createMember(c.env, await form(c))
  return redirect(c, '/settings/members', 'Account created.')
})
settingsWeb.on(['POST','DELETE'],'/users/:id/reset',ownerOnly,async(c)=>{
  await resetMember(c.env,c.req.param('id'),(await form(c)).password)
  return redirect(c,'/settings/members','Password reset and active sessions revoked.')
})
settingsWeb.delete('/users/:id',ownerOnly,async(c)=>{
  await deactivateMember(c.env,c.req.param('id'))
  return redirect(c,'/settings/members','Member removed.')
})
settingsWeb.delete('/settings/profile',ownerOnly,async(c)=>{
  const id=required(c.req.query('user_id'),'Member ID',64)
  await deactivateMember(c.env,id)
  return redirect(c,'/settings/profile','Member removed.')
})

settingsWeb.get('/settings/security', async (c) => {
  const user = c.get('user')
  return render(c, 'Security and API', <>
    <Heading title="Security and API"><a class="button-secondary" href="/settings/profile">Back to Settings</a></Heading>
    <Panel title="Two-factor authentication"><div class="flex flex-wrap items-center justify-between gap-4">
      <div class="text-sm space-y-1">
        <p>Two-factor authentication is <span class="font-medium">{user.otp_required?'enabled':'disabled'}</span></p>
        <p class="text-secondary">{user.otp_required?'Your account has an extra layer of protection.':'Enable two-factor authentication with an authenticator app.'}</p>
      </div>
      {user.otp_required
        ? <a class="button-secondary" href="/mfa/disable" data-turbo-method="delete" data-turbo-confirm="Disable two-factor authentication?">Disable 2FA</a>
        : <a class="button" href="/mfa/new">Enable 2FA</a>}
    </div>
    </Panel>
    <Panel title="API key"><a class="button-secondary" href="/settings/api_key">Manage API key</a></Panel>
    {user.role==='owner'&&<Panel title="OAuth applications">
      <p class="text-sm text-secondary">Register and manage OAuth clients that access this household.</p>
      <a class="button-secondary mt-3" href="/oauth/applications">Manage OAuth applications</a>
    </Panel>}
  </>)
})

function oauthApplicationParams(data:Record<string,string|string[]>) {
  return {
    name:data['doorkeeper_application[name]'],redirect_uri:data['doorkeeper_application[redirect_uri]'],
    scope:data['doorkeeper_application[scopes]'],
    confidential:data['doorkeeper_application[confidential]']??data['doorkeeper_application[confidential_default]'],
  }
}

settingsWeb.get('/oauth/applications',ownerOnly,async(c)=>{
  const applications=await rows<OAuthApplication>(c.env.DB,"SELECT id,name,redirect_uri,scope,confidential FROM oauth_clients WHERE owner_id=? AND client_kind='user' ORDER BY name COLLATE NOCASE",c.get('user').id)
  return render(c,'OAuth applications',<ApplicationsIndex applications={applications} />)
})
settingsWeb.get('/oauth/applications/new',ownerOnly,(c)=>render(c,'New OAuth application',<>
  <Heading title="New OAuth application"><a class="button-secondary" href="/oauth/applications">Cancel</a></Heading>
  <Panel><ApplicationForm action="/oauth/applications" button="Create application" /></Panel>
</>))
settingsWeb.post('/oauth/applications',ownerOnly,async(c)=>{
  const created=await createOAuthClient(c.env,c.get('user'),oauthApplicationParams(await form(c)))
  if(created.secret) await sql(c.env.DB,"UPDATE sessions SET settings=json_set(settings,'$.oauth_application_flash',json(?)) WHERE digest=?",
    JSON.stringify({id:created.id,secret:created.secret}),c.get('sessionDigest')).run()
  return redirect(c,'/oauth/applications/'+created.id)
})
settingsWeb.get('/oauth/applications/:id',ownerOnly,async(c)=>{
  const application=await oauthApplication(c.env,c.get('user'),c.req.param('id'))
  if(!application) return c.notFound()
  const session=await first<{settings:string}>(c.env.DB,'SELECT settings FROM sessions WHERE digest=?',c.get('sessionDigest'))
  let secret:string|undefined
  try {
    const settings=JSON.parse(session?.settings??'{}') as {oauth_application_flash?:{id:string;secret:string}}
    if(settings.oauth_application_flash?.id===application.id) {
      secret=settings.oauth_application_flash.secret
      await sql(c.env.DB,"UPDATE sessions SET settings=json_remove(settings,'$.oauth_application_flash') WHERE digest=?",c.get('sessionDigest')).run()
    }
  } catch {}
  return render(c,application.name,<ApplicationShow application={application} secret={secret} />)
})
settingsWeb.get('/oauth/applications/:id/edit',ownerOnly,async(c)=>{
  const application=await oauthApplication(c.env,c.get('user'),c.req.param('id'))
  if(!application) return c.notFound()
  return render(c,'Edit OAuth application',<>
    <Heading title="Edit OAuth application"><a class="button-secondary" href={'/oauth/applications/'+application.id}>Cancel</a></Heading>
    <Panel><ApplicationForm application={application} action={'/oauth/applications/'+application.id} /></Panel>
  </>)
})
settingsWeb.on(['PUT','PATCH','POST'],'/oauth/applications/:id',ownerOnly,async(c)=>{
  await updateOAuthClient(c.env,c.get('user'),c.req.param('id'),oauthApplicationParams(await form(c)))
  return redirect(c,'/oauth/applications/'+c.req.param('id'),'OAuth application updated.')
})
settingsWeb.delete('/oauth/applications/:id',ownerOnly,async(c)=>{
  await revoke(c.env,'client',c.req.param('id'),c.get('user'))
  return redirect(c,'/oauth/applications','OAuth application deleted.')
})
settingsWeb.get('/oauth/authorized_applications',async(c)=>{
  const applications=await rows<AuthorizedOAuthApplication>(c.env.DB,`SELECT c.id,c.name,MAX(t.created_at) AS created_at FROM oauth_tokens t
    JOIN oauth_clients c ON c.id=t.client_id WHERE t.user_id=? GROUP BY c.id ORDER BY MAX(t.created_at) DESC`,c.get('user').id)
  return render(c,'Authorized applications',<AuthorizedApplicationsIndex applications={applications} />)
})
settingsWeb.delete('/oauth/authorized_applications/:id',async(c)=>{
  await sql(c.env.DB,'DELETE FROM oauth_tokens WHERE user_id=? AND client_id=?',c.get('user').id,c.req.param('id')).run()
  return redirect(c,'/oauth/authorized_applications','Application access revoked.')
})

function oauthReturnPage(c:Parameters<typeof render>[0],uri:string,values:Record<string,string|undefined>) {
  const responseMode=values.response_mode||'query'
  const responseValues=Object.fromEntries(Object.entries(values).filter(([key])=>key!=='response_mode'))
  if(uri==='urn:ietf:wg:oauth:2.0:oob') return render(c,'Authorization code',<div class="mx-auto flex min-h-[70vh] max-w-lg flex-col items-center justify-center space-y-5 text-center">
    <h1 class="text-2xl font-medium">{values.error?'Authorization denied':'Authorization complete'}</h1><div class="w-full rounded-lg bg-surface-inset p-4 text-left">
      <p class="mb-2 text-xs text-secondary">{values.error?'Error':'Authorization code'}</p><code class="break-all">{values.code??values.error??''}</code>
    </div><p class="text-sm text-secondary">{values.error?'The request was denied.':'Copy this code and paste it into the application.'}</p>
  </div>,200,{sidebar:false})
  if(responseMode==='form_post') {
    if(!/^https?:/.test(uri)) throw new InputError('Form post response mode requires an HTTP callback URI.')
    return render(c,'Redirecting to application',<div class="mx-auto flex min-h-[70vh] max-w-lg flex-col items-center justify-center space-y-5 text-center">
      <h1 class="text-2xl font-medium">Redirecting you back to the application…</h1>
      <form method="post" action={uri} data-turbo="false" data-controller="oauth-form-post">
        {Object.entries(responseValues).filter(([,value])=>value!==undefined).map(([key,value])=><input type="hidden" name={key} value={value} />)}
        <button class="button-secondary">Continue</button>
      </form>
    </div>,200,{sidebar:false})
  }
  const target=new URL(uri)
  if(responseMode==='fragment') {
    const fragment=new URLSearchParams()
    for(const [key,value] of Object.entries(responseValues)) if(value!==undefined) fragment.set(key,value)
    target.hash=fragment.toString()
    return c.redirect(target.toString(),303)
  }
  for(const [key,value] of Object.entries(responseValues)) if(value!==undefined) target.searchParams.set(key,value)
  return c.redirect(target.toString(),303)
}

settingsWeb.get('/settings/api_key/new',async(c)=>{
  const user=c.get('user')
  const active=await first<{id:string}>(c.env.DB,'SELECT id FROM api_keys WHERE user_id=? AND revoked_at IS NULL LIMIT 1',user.id)
  if(active&&c.req.query('regenerate')!=='1') return redirect(c,'/settings/api_key')
  return render(c,'Create API key',<>
    <Heading title="Create API key"><a class="button-secondary" href="/settings/api_key">Cancel</a></Heading>
    <Panel title="New API key"><form method="post" action="/settings/api_key" class="grid max-w-xl gap-3">
      <Field name="api_key[name]" label="API key name" required />
      <Select name="api_key[scopes]" label="Permissions" options={[{value:'read',label:'Read only'},{value:'read_write',label:'Read/Write'}]} />
      {active&&<p class="text-sm text-secondary">Creating a replacement revokes your current key.</p>}
      <div><button class="button">Create API key</button></div>
    </form></Panel>
  </>)
})
settingsWeb.post('/settings/api_key',async(c)=>{
  const data=await form(c),user=c.get('user')
  const token=await createApiKey(c.env,user,{
    name:data['api_key[name]']??data.name,scope:data['api_key[scopes]']??data['api_key[scope]']??data.scope,
  })
  const stored=await first<{display_ciphertext:string|null}>(c.env.DB,
    'SELECT display_ciphertext FROM api_keys WHERE user_id=? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1',user.id)
  if(!stored?.display_ciphertext)
    await sql(c.env.DB,"UPDATE sessions SET settings=json_set(settings,'$.api_key_flash',?) WHERE digest=?",token,c.get('sessionDigest')).run()
  return redirect(c,'/settings/api_key','API key created.')
})
settingsWeb.get('/settings/api_key',async(c)=>{
  const user=c.get('user')
  const session=await first<{settings:string}>(c.env.DB,'SELECT settings FROM sessions WHERE digest=?',c.get('sessionDigest'))
  let token:string|undefined
  try {
    const settings=JSON.parse(session?.settings??'{}') as {api_key_flash?:unknown}
    if(typeof settings.api_key_flash==='string') token=settings.api_key_flash
  } catch {}
  if(token) await sql(c.env.DB,"UPDATE sessions SET settings=json_remove(settings,'$.api_key_flash') WHERE digest=?",c.get('sessionDigest')).run()
  const active=await first<{id:string;name:string;scope:string;created_at:string;last_used_at:string|null;display_ciphertext:string|null;display_iv:string|null}>(c.env.DB,
    "SELECT id,name,scope,created_at,last_used_at,display_ciphertext,display_iv FROM api_keys WHERE user_id=? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1",user.id)
  const storedToken=active?await decryptApiKeyDisplay(c.env,active.display_ciphertext,active.display_iv):null
  const displayToken=token??storedToken
  return render(c,'API key',<>
    <Heading title="API key"><a class="button-secondary" href="/settings/security">Back to Settings</a></Heading>
    {displayToken ? <Panel title={token?'API key created':'Current API key'}>
      <p class="text-sm text-secondary">Copy and store this key securely.</p>
      <code class="my-3 block break-all rounded-lg border border-secondary bg-surface-inset p-3">{displayToken}</code>
      <p class="text-sm">Use it with the <code>X-Api-Key</code> request header.</p>
    </Panel> : active ? <Panel title="Current API key">
      <dl class="space-y-3 text-sm"><div><dt class="text-secondary">Name</dt><dd>{active.name}</dd></div>
        <div><dt class="text-secondary">Permissions</dt><dd>{active.scope==='read_write'?'Read/Write':'Read only'}</dd></div>
        <div><dt class="text-secondary">Created</dt><dd>{active.created_at}</dd></div>
        <div><dt class="text-secondary">Last used</dt><dd>{active.last_used_at??'Never used'}</dd></div></dl>
      <p class="mt-4 text-sm text-secondary">The key is stored as a verifier and cannot be revealed again. Create a replacement if you no longer have it.</p>
      <div class="mt-4 flex gap-2"><a class="button-secondary" href="/settings/api_key/new?regenerate=1">Create new key</a>
        <a href="/settings/api_key" data-turbo-method="delete" data-turbo-confirm="Revoke this API key?" class="button-secondary text-red-600">Revoke key</a></div>
    </Panel> : <Panel title="Create your API key">
      <p class="text-sm text-secondary">Generate a key to access your accounts, balances and transactions programmatically.</p>
      <a class="button mt-4" href="/settings/api_key/new">Create API key</a>
    </Panel>}
  </>)
})
settingsWeb.delete('/settings/api_key',async(c)=>{
  const key=await first<{id:string}>(c.env.DB,'SELECT id FROM api_keys WHERE user_id=? AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1',c.get('user').id)
  if(key) await revoke(c.env,'key',key.id,c.get('user'))
  return redirect(c,'/settings/api_key',key?'API key revoked.':'No active API key.')
})
async function pendingMfaSetupPage(c:Parameters<typeof render>[0],notice?:string,status:200|422=200) {
  const user=c.get('user')
  const pending=await first<{otp_secret:string|null;otp_required:number}>(c.env.DB,
    'SELECT otp_secret,otp_required FROM users WHERE id=? AND active=1',user.id)
  if(!pending) throw new InputError('User not found.',404)
  if(pending.otp_required) return redirect(c,'/')
  let secret=pending.otp_secret
  if(!secret) {
    const generated=newMfaSetup(user)
    await sql(c.env.DB,'UPDATE users SET otp_secret=?,otp_last_counter=NULL WHERE id=? AND otp_required=0 AND otp_secret IS NULL',generated.secret,user.id).run()
    secret=(await first<{otp_secret:string|null}>(c.env.DB,'SELECT otp_secret FROM users WHERE id=?',user.id))?.otp_secret ?? generated.secret
  }
  const setup=newMfaSetup(user,secret)
  return render(c,'Set up two-factor authentication',<>
    <Heading title="Set up two-factor authentication" description="Scan this code with an authenticator app, then enter its six-digit code." />
    <Panel><div class="grid max-w-md gap-4">{notice&&<Notice message={notice} error />}
      <canvas data-controller="mfa-qr" data-mfa-qr-uri-value={setup.uri} aria-label="Two-factor authentication QR code" />
      <p class="break-all font-mono text-xs text-secondary">{setup.secret}</p>
      <form method="post" action="/mfa" class="grid gap-3">
        <Field name="code" label="Authenticator code" inputMode="numeric" autocomplete="one-time-code" required />
        <button class="button">Enable two-factor authentication</button>
      </form></div></Panel>
  </>,status)
}

settingsWeb.get('/mfa/new',(c)=>pendingMfaSetupPage(c))
settingsWeb.post('/mfa',async(c)=>{
  const data=await form(c)
  let codes:string[]
  try { codes=await enablePendingMfa(c.env,c.get('user'),data.code ?? data.otp_code) }
  catch(error) {
    if(!(error instanceof InputError)) throw error
    return pendingMfaSetupPage(c,error.message,422)
  }
  return render(c,'Backup codes',<>
    <Heading title="Backup codes" description="Copy these somewhere safe. Each code can only be used once." />
    <Panel><ul class="grid gap-2 font-mono sm:grid-cols-2">{codes.map((code)=><li>{code}</li>)}</ul></Panel>
    <a class="button-secondary" href="/settings/security">Done</a>
  </>)
})
settingsWeb.delete('/mfa/disable',async(c)=>{
  await clearMfa(c.env,c.get('user'))
  return redirect(c,'/settings/security','Two-factor authentication disabled.')
})
settingsWeb.get('/oauth/authorize', async (c) => {
  const data = c.req.query()
  const client = await authorizeClient(c, data)
  const fields = ['client_id','redirect_uri','response_type','response_mode','scope','state','code_challenge_method','code_challenge','display']
  return render(c, 'Authorize application', <><Heading title="Authorize application" />
    <Panel>
      <p class="mb-4 text-sm">{client.name} requests {data.scope === 'read_write' ? 'read and write' : 'read-only'} access to your family data.</p>
      <form method="post" action="/oauth/authorize" class="flex gap-2">
        {fields.map((key) => <input type="hidden" name={key} value={data[key] ?? (key === 'scope' ? 'read' : '')} />)}
        <button class="button" name="approval" value="allow">Allow</button>
      </form>
      <form method="post" action="/oauth/authorize" class="mt-2">
        {fields.map((key) => <input type="hidden" name={key} value={data[key] ?? (key === 'scope' ? 'read' : '')} />)}
        <input type="hidden" name="_method" value="delete" />
        <button class="button-secondary">Deny</button>
      </form>
    </Panel>
  </>)
})
settingsWeb.on(['POST','DELETE'],'/oauth/authorize', async (c) => {
  const data = stringForm(await form(c))
  const client = await authorizeClient(c, data)
  if (c.req.method!=='DELETE'&&data._method!=='delete'&&data.approval==='allow') {
    const code=await issueCode(c,client,data)
    return oauthReturnPage(c,data.redirect_uri,{code,state:data.state,response_mode:data.response_mode})
  }
  return oauthReturnPage(c,data.redirect_uri,{error:'access_denied',state:data.state,response_mode:data.response_mode})
})
