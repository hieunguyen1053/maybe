import { Hono } from 'hono'
import {
  createApiKey, createMember, createOAuthClient, disableMfa, enableMfa, newMfaSetup, ownerOnly,
  resetMember, deactivateMember, revoke, securitySettings, changePassword, authorizeClient, issueCode,
} from '../concerns/authentication'
import { first, InputError, required, rows, sql } from '../../models/application_record'
import { form, redirect, render, stringForm } from '../application_controller'
import type { Environment, User } from '../../../config/worker_types'
import { Empty, Field, Heading, Panel, PostButton, Select } from '../../views/layouts/application'
import { csvDateFormats } from '../../jobs/application_job'
import { periods } from '../../models/period'

export const settingsWeb = new Hono<Environment>()

settingsWeb.get('/settings/profile', (c) => {
  const user = c.get('user')
  return render(c, 'Settings', <>
    <Heading title="Settings">
      <a class="button-secondary" href="/settings/preferences">Preferences</a>
      <a class="button-secondary" href="/settings/security">Security and API</a>
      {user.role === 'owner' && <a class="button-secondary" href="/settings/members">Members</a>}
      {user.role === 'owner' && <a class="button-secondary" href="/family_exports">Export data</a>}
    </Heading>
    <Panel title="Profile"><form method="post" action="/settings/profile" class="grid max-w-md gap-3">
      <Field name="name" label="Name" value={user.name} required />
      <p class="text-sm text-secondary">{user.email}</p><div><button class="button">Save profile</button></div>
    </form></Panel>
    <Panel title="Profile photo"><div class="flex flex-wrap items-start gap-4">
      <img class="h-16 w-16 rounded-full object-cover" src={`/settings/avatar/${user.id}`} width="64" height="64" alt="Profile photo" />
      <form class="grid gap-3" data-controller="avatar-upload" data-action="submit->avatar-upload#upload">
        <Field label="Choose photo" name="avatar" type="file" accept="image/jpeg,image/png,image/webp" required />
        <div><button class="button-secondary">Upload photo</button></div>
        <p class="text-sm text-secondary" data-avatar-upload-target="status" role="status"></p>
      </form><PostButton action="/settings/avatar/delete" danger>Remove photo</PostButton>
    </div></Panel>
    <Panel title="Change password"><form method="post" action="/settings/password" class="grid max-w-md gap-3">
      <Field name="current_password" label="Current password" type="password" autocomplete="current-password" required />
      <Field name="password" label="New password" type="password" autocomplete="new-password" minLength={8} required />
      <div><button class="button">Change password</button></div>
    </form></Panel>
  </>)
})
settingsWeb.get('/settings/preferences',async(c)=>{
  const [family,user]=await Promise.all([
    first<{name:string;currency:string;locale:string;timezone:string;date_format:string;country:string}>(c.env.DB,'SELECT * FROM family_preferences WHERE id=1'),
    first<{theme:string;default_period:string}>(c.env.DB,'SELECT theme,default_period FROM users WHERE id=?',c.get('user').id),
  ])
  return render(c,'Preferences',<>
    <Heading title="Preferences"><a class="button-secondary" href="/settings/profile">Back to Settings</a></Heading>
    <Panel title="Household preferences"><form method="post" action="/settings/preferences" class="grid max-w-xl gap-3 sm:grid-cols-2">
      <Field name="name" label="Household name" value={family?.name ?? 'My Household'} required />
      <label class="grid gap-1.5"><span class="text-sm font-medium">Base currency</span><input value={family?.currency ?? 'VND'} disabled /></label>
      <Select name="date_format" label="Date format" selected={family?.date_format ?? '%m-%d-%Y'} options={csvDateFormats.map(([label,value])=>({value,label}))} />
      <label class="grid gap-1.5"><span class="text-sm font-medium">Country</span><input value="Vietnam" disabled /></label>
      <label class="grid gap-1.5"><span class="text-sm font-medium">Time zone</span><input value="Asia/Ho_Chi_Minh" disabled /></label>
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
  if(typeof data.name==='string' || typeof data.date_format==='string' || typeof data.locale==='string') {
    const format=typeof data.date_format==='string' ? data.date_format : (await first<{date_format:string}>(c.env.DB,'SELECT date_format FROM family_preferences WHERE id=1'))?.date_format ?? '%m-%d-%Y'
    if(!csvDateFormats.some(([,value])=>value===format)) throw new InputError('Select a valid date format.')
    const locale=typeof data.locale==='string' ? data.locale : 'en'
    if(locale!=='en') throw new InputError('Only English is currently available.')
    await sql(c.env.DB,`UPDATE family_preferences SET name=?,locale=?,date_format=? WHERE id=1`,
      typeof data.name==='string'?required(data.name,'Household name',120): (await first<{name:string}>(c.env.DB,'SELECT name FROM family_preferences WHERE id=1'))?.name ?? 'My Household',
      locale,format).run()
  }
  const user=c.get('user')
  const theme=data.theme==='light'||data.theme==='dark' ? data.theme : data.theme==='system' ? 'system' : undefined
  const defaultPeriod=typeof data.default_period==='string'&&Object.hasOwn(periods,data.default_period) ? data.default_period : undefined
  if(theme) await sql(c.env.DB,'UPDATE users SET theme=? WHERE id=?',theme,user.id).run()
  if(defaultPeriod) await sql(c.env.DB,'UPDATE users SET default_period=? WHERE id=?',defaultPeriod,user.id).run()
  return redirect(c,'/settings/preferences','Preferences saved.')
})
settingsWeb.post('/settings/profile', async (c) => {
  const data = await form(c)
  await sql(c.env.DB, 'UPDATE users SET name=? WHERE id=?', required(data.name, 'Name', 120), c.get('user').id).run()
  return redirect(c, '/settings/profile', 'Profile saved.')
})
settingsWeb.post('/settings/password', async (c) => {
  await changePassword(c.env, c.get('user'), await form(c))
  return redirect(c, '/settings/profile', 'Password changed.')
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
  const user = await first<{ name: string }>(db, 'SELECT name FROM users WHERE id=?', id)
  if (!user) return c.notFound()
  const letters = user.name.split(/\s+/).slice(0, 2).map((n) => Array.from(n)[0]).join('').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '')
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
            <form method="post" action={`/settings/members/${member.id}/reset`} class="mt-3 grid gap-3">
              <Field name="password" label="New password" type="password" autocomplete="new-password" minLength={8} required />
              <button class="button-secondary">Reset password</button>
            </form>
          </details>
          <a class="rounded-lg px-3 py-2 text-red-600 text-sm border border-secondary" href={`/settings/profile?user_id=${member.id}`}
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
settingsWeb.post('/settings/members/:id/reset', ownerOnly, async (c) => {
  await resetMember(c.env, c.req.param('id'), (await form(c)).password)
  return redirect(c, '/settings/members', 'Password reset and active sessions revoked.')
})
settingsWeb.post('/settings/members/:id/delete', ownerOnly, async (c) => {
  await deactivateMember(c.env,c.req.param('id'))
  return redirect(c,'/settings/members','Member removed.')
})
settingsWeb.delete('/settings/profile',ownerOnly,async(c)=>{
  const id=required(c.req.query('user_id'),'Member ID',64)
  await deactivateMember(c.env,id)
  return redirect(c,'/settings/profile','Member removed.')
})

const scopes = [{ value: 'read', label: 'Read only' }, { value: 'read_write', label: 'Read and write' }]
settingsWeb.get('/settings/security', async (c) => {
  const user = c.get('user')
  const { keys, clients } = await securitySettings(c.env, user)
  const setup = user.otp_secret ? null : newMfaSetup(user)
  return render(c, 'Security and API', <>
    <Heading title="Security and API"><a class="button-secondary" href="/settings/profile">Back to Settings</a></Heading>
    <Panel title="Two-factor authentication">
      {setup ? <div class="grid items-start gap-4 sm:grid-cols-[180px_minmax(0,1fr)]">
        <div><canvas data-controller="mfa-qr" data-mfa-qr-uri-value={setup.uri} aria-label="Two-factor authentication QR code"></canvas>
          <p class="break-all text-xs text-secondary">{setup.secret}</p></div>
        <form method="post" action="/settings/mfa" class="grid max-w-md gap-3">
          <input type="hidden" name="secret" value={setup.secret} />
          <Field name="password" label="Current password" type="password" autocomplete="current-password" required />
          <Field name="otp_code" label="Authenticator code" inputMode="numeric" autocomplete="one-time-code" required />
          <div><button class="button-secondary">Enable two-factor authentication</button></div>
        </form>
      </div> : <form method="post" action="/settings/mfa/disable" class="grid max-w-md gap-3">
        <p class="text-sm text-secondary">Two-factor authentication is enabled.</p>
        <Field name="password" label="Current password" type="password" autocomplete="current-password" required />
        <Field name="otp_code" label="Verification code or backup code" autocomplete="one-time-code" required />
        <div><button class="button-secondary">Disable two-factor authentication</button></div>
      </form>}
    </Panel>
    <Panel title="API key">
      <form action="/settings/api_keys" method="post" class="grid items-end gap-3 sm:grid-cols-3">
        <Field name="name" label="API key name" required /><Select name="scope" label="Permission" options={scopes} />
        <button class="button-secondary">Create API key</button>
      </form>
      {!!keys.length && <ul class="mt-4 divide-y divide-gray-200">{keys.map((key) => <li class="flex items-center justify-between gap-3 py-3 text-sm">
        <span>{key.name} · {scopes.find((s) => s.value === key.scope)?.label}</span>
        <PostButton action={`/settings/api_keys/${key.id}/delete`} danger>Revoke</PostButton>
      </li>)}</ul>}
    </Panel>
    <Panel title="OAuth applications">
      <form action="/settings/oauth_clients" method="post" class="grid items-end gap-3 sm:grid-cols-4">
        <Field name="name" label="Application name" required /><Field name="redirect_uri" label="Redirect URI" type="url" required />
        <Select name="scope" label="Maximum permission" options={scopes} /><button class="button-secondary">Create application</button>
      </form>
      {!!clients.length && <ul class="mt-4 divide-y divide-gray-200">{clients.map((client) => <li class="flex items-center justify-between gap-3 py-3 text-sm">
        <span>{client.name} · <code>{client.id}</code></span>
        <PostButton action={`/settings/oauth_clients/${client.id}/delete`} danger>Revoke</PostButton>
      </li>)}</ul>}
    </Panel>
  </>)
})
settingsWeb.post('/settings/mfa', async (c) => {
  const data = await form(c)
  const codes = await enableMfa(c.env, c.get('user'), data.password, data.secret, data.otp_code)
  return render(c, 'Backup codes', <>
    <Heading title="Backup codes" description="Copy these somewhere safe. Each code can only be used once." />
    <Panel><ul class="grid gap-2 font-mono sm:grid-cols-2">{codes.map((code) => <li>{code}</li>)}</ul></Panel>
    <a class="button-secondary" href="/settings/security">Done</a>
  </>)
})
settingsWeb.post('/settings/mfa/disable', async (c) => {
  const data = await form(c)
  await disableMfa(c.env, c.get('user'), data.password, data.otp_code)
  return redirect(c, '/settings/security', 'Two-factor authentication disabled.')
})
settingsWeb.post('/settings/api_keys', async (c) => {
  const token = await createApiKey(c.env, c.get('user'), await form(c))
  return render(c, 'API key created', <><Heading title="API key created" description="Copy this key now. It will not be shown again." /><Panel><code class="break-all">{token}</code></Panel>
    <a class="button-secondary" href="/settings/security">Done</a></>)
})
settingsWeb.post('/settings/api_keys/:id/delete', async (c) => {
  await revoke(c.env, 'key', c.req.param('id'), c.get('user'))
  return redirect(c, '/settings/security')
})
settingsWeb.post('/settings/oauth_clients', async (c) => {
  const client = await createOAuthClient(c.env, c.get('user'), await form(c))
  return render(c, 'OAuth application created', <><Heading title="OAuth application created" description="Copy these credentials to configure your application." />
    <Panel><dl class="space-y-3"><div><dt>Client ID</dt><dd><code>{client.id}</code></dd></div><div><dt>Client secret</dt><dd><code class="break-all">{client.secret}</code></dd></div></dl></Panel>
    <a class="button-secondary" href="/settings/security">Done</a></>)
})
settingsWeb.post('/settings/oauth_clients/:id/delete', async (c) => {
  await revoke(c.env, 'client', c.req.param('id'), c.get('user'))
  return redirect(c, '/settings/security')
})

settingsWeb.get('/oauth/authorize', async (c) => {
  const data = c.req.query()
  const client = await authorizeClient(c, data)
  const fields = ['client_id', 'redirect_uri', 'response_type', 'scope', 'state', 'code_challenge_method', 'code_challenge']
  return render(c, 'Authorize application', <><Heading title="Authorize application" />
    <Panel>
      <p class="mb-4 text-sm">{client.name} requests {data.scope === 'read_write' ? 'read and write' : 'read-only'} access to your family data.</p>
      <form method="post" action="/oauth/authorize" class="flex gap-2">
        {fields.map((key) => <input type="hidden" name={key} value={data[key] ?? (key === 'scope' ? 'read' : '')} />)}
        <button class="button" name="approval" value="allow">Allow</button>
        <button class="button-secondary" name="approval" value="deny">Deny</button>
      </form>
    </Panel>
  </>)
})
settingsWeb.post('/oauth/authorize', async (c) => {
  const data = stringForm(await form(c))
  const client = await authorizeClient(c, data)
  if (data.approval === 'allow') return c.redirect(await issueCode(c, client, data), 303)
  const target = new URL(client.redirect_uri)
  target.searchParams.set('error', 'access_denied')
  if (data.state) target.searchParams.set('state', data.state)
  return c.redirect(target.toString(), 303)
})
