import type { Context } from 'hono'
import { raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import { InputError } from '../models/application_record'
import type { Environment } from '../../config/worker_types'
import { Page } from '../views/layouts/application'

export type AppContext = Context<Environment>

export async function render(c: AppContext, title: string, content: Child, status: 200 | 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500 | 503 = 200, options: { frame?: 'modal' | 'drawer'; sidebar?: boolean; rightPanel?: Child } = {}) {
  c.header('Cache-Control', 'no-store')
  const user = c.get('user')
  const flash = c.req.query('notice')
  const categoryId=c.req.query('cta_category_id')
  const categoryName=c.req.query('cta_category_name')
  const cta=categoryId&&categoryName?{categoryId,categoryName}:undefined
  if (options.frame && c.req.header('turbo-frame') === options.frame) return c.html(<>{content}</>, status)
  const sidebar = user && status < 500 && options.sidebar !== false ? await c.env.COMPUTE.getByName('report').report() : undefined
  return c.html(<>{raw('<!doctype html>')}<Page title={title} user={user} path={c.req.path} frame={options.frame}
    flash={flash?.slice(0, 180)} nonce={c.get('secureHeadersNonce')} accounts={sidebar?.accounts} householdCurrency={sidebar?.currency}
    sidebarTab={c.get('sidebarTab')} ledgerRevision={c.get('ledgerRevision')} cta={cta} rightPanel={options.rightPanel}>{content}</Page></>, status)
}

export function redirect(c: AppContext, path: string, message?: string) {
  return c.redirect(noticePath(path, message), 303)
}

export function noticePath(path: string, message?: string) {
  if (!message) return path
  const [pathname, search] = path.split('?', 2)
  const params = new URLSearchParams(search)
  params.set('notice', message)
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

export async function form(c: AppContext) {
  if (Number(c.req.header('content-length') ?? 0) > 64_000) throw new InputError('Request is too large.', 413)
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

export async function enqueueReport(c: AppContext) {
  const db = c.env.DB
  const time = Math.floor(Date.now() / 1000)
  const id = 'report:' + Math.floor(time / 30)
  const result = await db.prepare("INSERT INTO jobs(id,kind,ref) VALUES (?,'rebuild','report') ON CONFLICT(id) DO NOTHING").bind(id).run()
  if (result.meta.changes) {
    try { await c.env.JOBS.send({ id }) } catch { console.warn('Report dispatch will be retried', { job: id }) }
  }
}
