import { Hono } from 'hono'
import { raw } from 'hono/html'
import type { Environment } from '../../config/worker_types'
import { first, InputError, sql } from '../models/application_record'
import { form, redirect, render, type AppContext } from './application_controller'
import { sameOrigin, signOut, signedIn, startWebLogin } from './concerns/authentication'
import { Login } from '../views/sessions/new'

export const sessionRoutes = new Hono<Environment>()

const allowedNext = (value: unknown) => typeof value === 'string' && /^\/oauth\/authorize\?[^\r\n]*$/.test(value) && value.length < 1500 ? value : undefined

function login(c: AppContext, message?: string, status: 200 | 401 | 422 | 429 = 200, next?: string) {
  c.header('Cache-Control', 'no-store')
  return c.html(<>{raw('<!doctype html>')}<Login message={message} notice={c.req.query('notice')?.slice(0, 180)} next={next} nonce={c.get('secureHeadersNonce')} /></>, status)
}

sessionRoutes.get('/sessions/new', (c) => login(c, undefined, 200, allowedNext(c.req.query('next'))))
sessionRoutes.post('/sessions', sameOrigin, async (c) => {
  const body = await form(c)
  const next = allowedNext(body.next)
  try {
    const verifying = await startWebLogin(c, body, next)
    return redirect(c, verifying ? '/mfa/verify' : next ?? '/')
  } catch (error) {
    if (error instanceof InputError) return login(c, error.status === 429 ? 'Too many attempts. Try again later.' : 'Invalid email or password.',
      error.status === 429 ? 429 : error.status === 401 ? 401 : 422, next)
    throw error
  }
})

sessionRoutes.on(['DELETE', 'POST'], '/sessions/:id', signedIn, sameOrigin, async (c) => {
  if (c.req.method === 'POST' && (await form(c))._method !== 'delete') return c.notFound()
  const sessionOwner = c.get('trueUser') ?? c.get('user')
  const session = await first<{ digest: string }>(c.env.DB, 'SELECT digest FROM sessions WHERE id=? AND user_id=?', c.req.param('id'), sessionOwner.id)
  if (!session) return c.notFound()
  if (session.digest === c.get('sessionDigest')) await signOut(c)
  else await sql(c.env.DB, 'DELETE FROM sessions WHERE id=? AND user_id=?', c.req.param('id'), sessionOwner.id).run()
  return redirect(c, '/sessions/new', 'You have signed out successfully.')
})
