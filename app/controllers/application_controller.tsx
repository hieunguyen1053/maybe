import type { Context } from 'hono'
import { raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import { first, InputError, sql } from '../models/application_record'
import { visibleSyncs } from '../models/sync'
import type { Environment } from '../../config/worker_types'
import { Page } from '../views/layouts/application'
import { SettingsLayout } from '../views/layouts/settings'
import { WizardLayout, type WizardNavigation } from '../views/layouts/wizard'
import { isSettingsPage } from '../views/settings/_settings_nav'
import { ImpersonationBanners } from '../views/impersonation/banners'

export type AppContext = Context<Environment>
export type FlashKind = 'notice' | 'alert'

export async function storeFlash(c: AppContext, message: string, kind: FlashKind = 'notice') {
  await sql(c.env.DB, "UPDATE sessions SET settings=json_set(settings,'$.rails_flash',json(?)) WHERE digest=?",
    JSON.stringify({ message, kind }), c.get('sessionDigest')).run()
}

export async function consumeFlash(c: AppContext) {
  const stored = await first<{ message: string | null; kind: FlashKind | null }>(c.env.DB,
    "SELECT json_extract(settings,'$.rails_flash.message') AS message,json_extract(settings,'$.rails_flash.kind') AS kind FROM sessions WHERE digest=?",
    c.get('sessionDigest'))
  if (!stored?.message) return undefined
  await sql(c.env.DB, "UPDATE sessions SET settings=json_remove(settings,'$.rails_flash') WHERE digest=? AND json_extract(settings,'$.rails_flash.message')=?",
    c.get('sessionDigest'), stored.message).run()
  return { message: stored.message, kind: stored.kind ?? 'notice' }
}

export async function redirectWithFlash(c: AppContext, path: string, message: string, kind: FlashKind = 'notice') {
  await storeFlash(c, message, kind)
  return c.redirect(path, 303)
}

export function syncVisibility(c:AppContext) {
  const pending = c.get('syncVisibility') ?? visibleSyncs(c.env.DB)
  c.set('syncVisibility',pending)
  return pending
}

export function impersonationBanner(c:AppContext) {
  const trueUser=c.get('trueUser')
  const state=c.get('impersonation')
  return trueUser&&state?<ImpersonationBanners trueUser={trueUser} state={state} />:undefined
}

export async function render(c: AppContext, title: string, content: Child, status: 200 | 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500 | 503 = 200, options: {
  frame?: 'modal' | 'drawer'; sidebar?: boolean; rightPanel?: Child; wizard?:WizardNavigation; flash?:string; flashError?:boolean
} = {}) {
  c.header('Cache-Control', 'no-store')
  const user = c.get('user')
  const alert = c.req.query('alert')
  const queryNotice = c.req.query('notice')
  const pendingFlash = user ? await consumeFlash(c) : undefined
  const flash = (alert ?? queryNotice ?? options.flash ?? pendingFlash?.message)?.slice(0, 180)
  const flashError = alert !== undefined ? true : queryNotice !== undefined ? false :
    options.flash !== undefined ? Boolean(options.flashError) : pendingFlash?.kind === 'alert'
  const categoryId=c.req.query('cta_category_id')
  const categoryName=c.req.query('cta_category_name')
  const cta=categoryId&&categoryName?{categoryId,categoryName}:undefined
  const topBanner=user?impersonationBanner(c):undefined
  if (options.frame && c.req.header('turbo-frame') === options.frame) return c.html(<>{content}</>, status)
  if (user && options.wizard) return c.html(<>{raw('<!doctype html>')}<WizardLayout user={user} sessionId={c.get('sessionId')} title={title}
    nonce={c.get('secureHeadersNonce')} alert={flash} alertIsError={flashError} topBanner={topBanner} {...options.wizard}>{content}</WizardLayout></>,status)
  if (user && !options.frame && isSettingsPage(c.req.path)) {
    const returnTo = returnPath(c.req.query('return_to'))
    if (returnTo && returnTo!==c.get('previousPath'))
      await sql(c.env.DB,"UPDATE sessions SET settings=json_set(settings,'$.return_to',?) WHERE digest=?",returnTo,c.get('sessionDigest')).run()
    return c.html(<>{raw('<!doctype html>')}<SettingsLayout title={title} user={user} sessionId={c.get('sessionId')} path={c.req.path}
      previous={returnTo??returnPath(c.get('previousPath'))??'/'} flash={flash} flashError={flashError} nonce={c.get('secureHeadersNonce')}
      revision={c.get('ledgerRevision')} topBanner={topBanner}>{content}</SettingsLayout></>,status)
  }
  const [sidebar,syncs] = user && status < 500 && options.sidebar !== false
    ? await Promise.all([c.env.COMPUTE.getByName('report').report(),syncVisibility(c)]) : []
  return c.html(<>{raw('<!doctype html>')}<Page title={title} user={user} sessionId={c.get('sessionId')} path={c.req.path} fullPath={c.req.path+new URL(c.req.url).search} frame={options.frame}
    flash={flash} flashError={flashError} nonce={c.get('secureHeadersNonce')} accounts={sidebar?.accounts} householdCurrency={sidebar?.currency}
    sidebarTab={c.get('sidebarTab')} ledgerRevision={c.get('ledgerRevision')} syncingAccounts={syncs?.accountIds}
    cta={cta} rightPanel={options.rightPanel} topBanner={topBanner}>{content}</Page></>, status)
}

export function redirect(c: AppContext, path: string, message?: string) {
  return c.redirect(noticePath(path, message), 303)
}

export function redirectAlert(c:AppContext,path:string,message:string) {
  return c.redirect(noticePath(path,message,'alert'),303)
}

export function noticePath(path: string, message?: string, field:'notice'|'alert'='notice') {
  if (!message) return path
  const [pathname, search] = path.split('?', 2)
  const params = new URLSearchParams(search)
  params.set(field, message)
  return `${pathname}?${params}`
}

export function returnPath(value: unknown) {
  return typeof value === 'string' && /^\/(?!\/)[^\\\r\n]*$/.test(value) ? value : undefined
}

export function backPath(c: AppContext, fallback: string) {
  const referer = c.req.header('referer')
  if (referer) {
    try {
      const previous = new URL(referer)
      if (previous.origin === new URL(c.req.url).origin && !previous.pathname.startsWith('//')) return previous.pathname + previous.search
    } catch {}
  }
  return fallback
}

export async function form(c: AppContext,limit=64_000) {
  if (Number(c.req.header('content-length') ?? 0) > limit) throw new InputError('Request is too large.', 413)
  const data = await c.req.formData()
  const result: Record<string, string | string[]> = {}
  for (const [key, value] of data) {
    if (typeof value !== 'string') continue
    const previous = result[key]
    result[key] = Array.isArray(previous) ? [...previous, value] : previous === undefined ? value : [previous, value]
  }
  return result
}

export function stringForm(data: Record<string, string | string[]>) {
  return Object.fromEntries(Object.entries(data).flatMap(([key, value]) => typeof value === 'string' ? [[key, value]] : []))
}

export async function jsonObject(c: AppContext, bytes = 128_000) {
  if (Number(c.req.header('content-length') ?? 0) > bytes) throw new InputError('Request is too large.', 413)
  const text = await c.req.text()
  if (new TextEncoder().encode(text).length > bytes) throw new InputError('Request is too large.', 413)
  let body: unknown
  try { body = JSON.parse(text) } catch { throw new InputError('Invalid JSON.', 400) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new InputError('JSON body must be an object.', 400)
  return body as Record<string, unknown>
}
