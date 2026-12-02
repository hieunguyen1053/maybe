import { Hono } from 'hono'
import {
  createMember, createOAuthClient, newMfaSetup, oauthApplication, ownerOnly, updateOAuthClient,
  revoke, changePassword, clearMfa, enablePendingMfa,
} from '../concerns/authentication'
import { first, InputError, required, rows, sql } from '../../models/application_record'
import { avatarData, avatarLimit, saveAvatar } from '../../models/user/avatar'
import { form, redirect, render } from '../application_controller'
import type { Environment, User } from '../../../config/worker_types'
import { Empty, Field, Heading, Notice, Panel, PostButton } from '../../views/layouts/application'
import { ApplicationsIndex, type OAuthApplication } from '../../views/doorkeeper/applications/index'
import { ApplicationForm } from '../../views/doorkeeper/applications/form'
import { ApplicationShow } from '../../views/doorkeeper/applications/show'

import { profileRoutes } from './profiles_controller'
import { preferenceRoutes } from './preferences_controller'
import { hostingRoutes } from './hostings_controller'
import { apiKeyRoutes } from './api_keys_controller'

export const settingsWeb = new Hono<Environment>()
settingsWeb.route('/',profileRoutes)
settingsWeb.route('/',preferenceRoutes)
settingsWeb.route('/',hostingRoutes)
settingsWeb.route('/',apiKeyRoutes)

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
  if (Number(c.req.header('content-length') ?? 0) > avatarLimit) throw new InputError('Image must be smaller than 300 KB.',413)
  await saveAvatar(c.env.DB,c.get('user').id,avatarData(await c.req.arrayBuffer(),mime)).run()
  return c.json({ ok: true })
})
settingsWeb.post('/settings/avatar/delete', async (c) => {
  await sql(c.env.DB, 'DELETE FROM avatars WHERE user_id=?', c.get('user').id).run()
  return redirect(c, '/settings/profile')
})

settingsWeb.get('/settings/members', ownerOnly, async (c) => {
  const members = await rows<User>(c.env.DB, `SELECT id,email,name,role,active FROM users WHERE role='member' AND active=1
    AND family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY name`)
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
  await createMember(c.env,c.get('user').id,await form(c))
  return redirect(c, '/settings/members', 'Account created.')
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
    <Panel title="Authorized applications"><a class="button-secondary" href="/oauth/authorized_applications">Review application access</a></Panel>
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
  const applications=await rows<OAuthApplication>(c.env.DB,`SELECT id,name,redirect_uri,scope,confidential FROM oauth_clients
    WHERE owner_id=? AND client_kind='user' ORDER BY created_at NULLS LAST,id`,c.get('user').id)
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
