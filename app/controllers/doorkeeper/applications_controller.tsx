import { Hono } from 'hono'
import { raw } from 'hono/html'
import {
  createOAuthClient, OAuthApplicationValidationError, oauthApplication, oauthAdminOnly, updateOAuthClient, revoke,
} from '../concerns/authentication'
import { first, InputError, rows, sql } from '../../models/application_record'
import { form, impersonationBanner, jsonObject, redirect, type AppContext } from '../application_controller'
import type { Environment } from '../../../config/worker_types'
import { Heading, Panel } from '../../views/layouts/application'
import { OAuthLayout } from '../../views/layouts/doorkeeper/application'
import { ApplicationsIndex, type OAuthApplication } from '../../views/doorkeeper/applications/index'
import { ApplicationForm } from '../../views/doorkeeper/applications/form'
import { ApplicationShow } from '../../views/doorkeeper/applications/show'

export const applicationRoutes = new Hono<Environment>()

function renderOAuthAdmin(c:AppContext,title:string,content:import('hono/jsx').Child,status:200|422=200) {
  c.header('Cache-Control','no-store')
  return c.html(<>{raw('<!doctype html>')}<OAuthLayout title={title} user={c.get('trueUser')??c.get('user')}
    notice={c.req.query('notice')?.slice(0,180)} nonce={c.get('secureHeadersNonce')} topBanner={impersonationBanner(c)} wide>
    {content}
  </OAuthLayout></>,status)
}

function applicationParams(data: Record<string, unknown>) {
  const application = data.doorkeeper_application
  if (application && typeof application === 'object' && !Array.isArray(application))
    data = application as Record<string, unknown>
  const scalar = (value: unknown) => value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? value : undefined
  const value = (key: string, formKey: string) => scalar(Object.hasOwn(data, key) ? data[key] : data[formKey])
  return {
    name: value('name', 'doorkeeper_application[name]'),
    redirect_uri: value('redirect_uri', 'doorkeeper_application[redirect_uri]'),
    scope: scalar(Object.hasOwn(data, 'scopes') ? data.scopes : Object.hasOwn(data, 'scope') ? data.scope : data['doorkeeper_application[scopes]']),
    confidential: scalar(Object.hasOwn(data, 'confidential') ? data.confidential :
      Object.hasOwn(data, 'doorkeeper_application[confidential]') ? data['doorkeeper_application[confidential]'] : data['doorkeeper_application[confidential_default]']),
  }
}

async function applicationInput(c: AppContext) {
  if (c.req.header('content-type')?.toLowerCase().includes('application/json')) {
    const body = await jsonObject(c)
    const application = body.doorkeeper_application
    if (!application || typeof application !== 'object' || Array.isArray(application))
      throw new InputError('Required parameters are missing or invalid.', 400)
    return applicationParams(application as Record<string, unknown>)
  }
  const data = await form(c)
  return applicationParams(Object.fromEntries(Object.entries(data).map(([key, value]) => [key, Array.isArray(value) ? value.at(-1) : value])))
}

function applicationJson(application: NonNullable<Awaited<ReturnType<typeof oauthApplication>>>, secret = application.secret_hash) {
  const timestamp = (value: number | null) => value === null ? null : new Date(value * 1000).toISOString()
  const serializedSecret = secret === application.secret_hash ? Buffer.from(secret, 'base64url').toString('hex') : secret
  return {
    id: application.rails_id ?? null, name: application.name, uid: application.id, secret: serializedSecret, redirect_uri: application.redirect_uri,
    scopes: application.scope, confidential: Boolean(application.confidential), created_at: timestamp(application.created_at),
    updated_at: timestamp(application.updated_at), owner_id: application.owner_id, owner_type: 'User',
  }
}

const acceptsJson = (c: AppContext) => c.req.header('Accept')?.includes('application/json') ?? false

applicationRoutes.get('/oauth/applications', oauthAdminOnly, async (c) => {
  if (acceptsJson(c)) {
    c.header('Vary', 'Accept')
    return c.body(null, 204)
  }
  const owner = c.get('trueUser') ?? c.get('user')
  const applications = await rows<OAuthApplication>(c.env.DB, `SELECT id,name,redirect_uri,COALESCE(scopes,scope) AS scope,confidential FROM oauth_clients
    WHERE owner_id=? AND client_kind='user' ORDER BY created_at NULLS LAST,id`, owner.id)
  return renderOAuthAdmin(c, 'Your applications', <ApplicationsIndex applications={applications} />)
})
applicationRoutes.get('/oauth/applications/new', oauthAdminOnly, (c) => renderOAuthAdmin(c, 'New Application', <>
  <Heading title="New OAuth application"><a class="button-secondary" href="/oauth/applications">Cancel</a></Heading>
  <Panel><ApplicationForm action="/oauth/applications" button="Create application" /></Panel>
</>))
applicationRoutes.post('/oauth/applications', oauthAdminOnly, async (c) => {
  const owner = c.get('trueUser') ?? c.get('user')
  const input = await applicationInput(c)
  let created: { id: string; secret: string }
  try { created = await createOAuthClient(c.env, owner, input) }
  catch (error) {
    if (error instanceof OAuthApplicationValidationError) {
      if (acceptsJson(c)) {
        c.header('Vary', 'Accept')
        return c.json({ errors: error.errors }, 422)
      }
      return renderOAuthAdmin(c, 'New Application', <>
        <Heading title="New OAuth application"><a class="button-secondary" href="/oauth/applications">Cancel</a></Heading>
        <Panel><ApplicationForm action="/oauth/applications" button="Create application" draft={input} fieldErrors={error.fieldErrors} /></Panel>
      </>, 422)
    }
    throw error
  }
  if (acceptsJson(c)) {
    const application = await oauthApplication(c.env, owner, created.id)
    if (!application) return c.notFound()
    c.header('Vary', 'Accept')
    return c.json(applicationJson(application, created.secret))
  }
  if (created.secret) await sql(c.env.DB, "UPDATE sessions SET settings=json_set(settings,'$.oauth_application_flash',json(?)) WHERE digest=?",
    JSON.stringify({ id: created.id, secret: created.secret }), c.get('sessionDigest')).run()
  return redirect(c, '/oauth/applications/' + created.id)
})
applicationRoutes.get('/oauth/applications/:id', oauthAdminOnly, async (c) => {
  const application = await oauthApplication(c.env, c.get('trueUser') ?? c.get('user'), c.req.param('id'))
  if (!application) return c.notFound()
  if (acceptsJson(c)) {
    c.header('Vary', 'Accept')
    return c.json(applicationJson(application))
  }
  const session = await first<{ settings: string }>(c.env.DB, 'SELECT settings FROM sessions WHERE digest=?', c.get('sessionDigest'))
  let secret: string | undefined
  try {
    const settings = JSON.parse(session?.settings ?? '{}') as { oauth_application_flash?: { id: string; secret: string } }
    if (settings.oauth_application_flash?.id === application.id) {
      secret = settings.oauth_application_flash.secret
      await sql(c.env.DB, "UPDATE sessions SET settings=json_remove(settings,'$.oauth_application_flash') WHERE digest=?", c.get('sessionDigest')).run()
    }
  } catch {}
  return renderOAuthAdmin(c, 'Application: '+application.name, <ApplicationShow application={application} secret={secret} />)
})
applicationRoutes.get('/oauth/applications/:id/edit', oauthAdminOnly, async (c) => {
  const application = await oauthApplication(c.env, c.get('trueUser') ?? c.get('user'), c.req.param('id'))
  if (!application) return c.notFound()
  return renderOAuthAdmin(c, 'Edit application', <>
    <Heading title="Edit OAuth application"><a class="button-secondary" href={'/oauth/applications/' + application.id}>Cancel</a></Heading>
    <Panel><ApplicationForm application={application} action={'/oauth/applications/' + application.id} /></Panel>
  </>)
})
applicationRoutes.on(['PUT', 'PATCH', 'POST'], '/oauth/applications/:id', oauthAdminOnly, async (c) => {
  const owner = c.get('trueUser') ?? c.get('user')
  const application = await oauthApplication(c.env, owner, c.req.param('id'))
  if (!application) return c.notFound()
  const input = await applicationInput(c)
  try { await updateOAuthClient(c.env, owner, application.id, input) }
  catch (error) {
    if (error instanceof OAuthApplicationValidationError) {
      if (acceptsJson(c)) {
        c.header('Vary', 'Accept')
        return c.json({ errors: error.errors }, 422)
      }
      return renderOAuthAdmin(c, 'Edit application', <>
        <Heading title="Edit OAuth application"><a class="button-secondary" href={'/oauth/applications/' + application.id}>Cancel</a></Heading>
        <Panel><ApplicationForm application={application} action={'/oauth/applications/' + application.id} draft={input}
          fieldErrors={error.fieldErrors} /></Panel>
      </>, 422)
    }
    throw error
  }
  if (acceptsJson(c)) {
    const updated = await oauthApplication(c.env, owner, application.id)
    if (!updated) return c.notFound()
    c.header('Vary', 'Accept')
    return c.json(applicationJson(updated))
  }
  return redirect(c, '/oauth/applications/' + application.id, 'OAuth application updated.')
})
applicationRoutes.delete('/oauth/applications/:id', oauthAdminOnly, async (c) => {
  const owner = c.get('trueUser') ?? c.get('user')
  const application = await oauthApplication(c.env, owner, c.req.param('id'))
  if (!application) return c.notFound()
  await revoke(c.env, 'client', application.id, owner)
  if (acceptsJson(c)) {
    c.header('Vary', 'Accept')
    return c.body(null, 204)
  }
  return redirect(c, '/oauth/applications', 'OAuth application deleted.')
})
