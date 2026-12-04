import { Hono } from 'hono'
import { raw } from 'hono/html'
import type { Environment } from '../../config/worker_types'
import { first, InputError, sql } from '../models/application_record'
import { clearMfa, enablePendingMfa, finishWebLogin, hasMfaChallenge, newMfaSetup, sameOrigin } from './concerns/authentication'
import { form, redirect, render } from './application_controller'
import { Field, Heading, Notice, Panel } from '../views/layouts/application'
import { VerifyMfa } from '../views/mfa/verify'

export const mfaRoutes = new Hono<Environment>()

mfaRoutes.get('/mfa/verify', async (c) => {
  c.header('Cache-Control', 'no-store')
  if (!await hasMfaChallenge(c)) return redirect(c, '/sessions/new')
  return c.html(<>{raw('<!doctype html>')}<VerifyMfa nonce={c.get('secureHeadersNonce')} /></>)
})
mfaRoutes.post('/mfa/verify', sameOrigin, async (c) => {
  const body = await form(c)
  try { return redirect(c, await finishWebLogin(c, body.code)) }
  catch (error) {
    if (!(error instanceof InputError)) throw error
    if (error.status === 401) return redirect(c, '/sessions/new')
    c.header('Cache-Control', 'no-store')
    return c.html(<>{raw('<!doctype html>')}<VerifyMfa notice={error.message} nonce={c.get('secureHeadersNonce')} /></>, error.status)
  }
})

async function pendingMfaSetupPage(c: Parameters<typeof render>[0], notice?: string, status: 200 | 422 = 200) {
  const user = c.get('user')
  const pending = await first<{ otp_secret: string | null; otp_required: number }>(c.env.DB,
    'SELECT otp_secret,otp_required FROM users WHERE id=? AND active=1', user.id)
  if (!pending) throw new InputError('User not found.', 404)
  if (pending.otp_required) return redirect(c, '/')
  let secret = pending.otp_secret
  if (!secret) {
    const generated = newMfaSetup(user)
    await sql(c.env.DB, 'UPDATE users SET otp_secret=?,otp_last_counter=NULL WHERE id=? AND otp_required=0 AND otp_secret IS NULL', generated.secret, user.id).run()
    secret = (await first<{ otp_secret: string | null }>(c.env.DB, 'SELECT otp_secret FROM users WHERE id=?', user.id))?.otp_secret ?? generated.secret
  }
  const setup = newMfaSetup(user, secret)
  return render(c, 'Set up two-factor authentication', <>
    <Heading title="Set up two-factor authentication" description="Scan this code with an authenticator app, then enter its six-digit code." />
    <Panel><div class="grid max-w-md gap-4">{notice && <Notice message={notice} error />}
      <canvas data-controller="mfa-qr" data-mfa-qr-uri-value={setup.uri} aria-label="Two-factor authentication QR code" />
      <p class="break-all font-mono text-xs text-secondary">{setup.secret}</p>
      <form method="post" action="/mfa" class="grid gap-3">
        <Field name="code" label="Authenticator code" inputMode="numeric" autocomplete="one-time-code" required />
        <button class="button">Enable two-factor authentication</button>
      </form></div></Panel>
  </>, status)
}

mfaRoutes.get('/mfa/new', (c) => pendingMfaSetupPage(c, c.req.query('alert')))
mfaRoutes.post('/mfa', async (c) => {
  const data = await form(c)
  let codes: string[]
  try { codes = await enablePendingMfa(c.env, c.get('user'), data.code ?? data.otp_code) }
  catch (error) {
    if (!(error instanceof InputError)) throw error
    if (error.message === 'Invalid MFA code.') {
      await clearMfa(c.env, c.get('user'))
      return c.redirect('/mfa/new?alert=' + encodeURIComponent('Invalid verification code. Please try again.'), 302)
    }
    return pendingMfaSetupPage(c, error.message, 422)
  }
  return render(c, 'Backup codes', <>
    <Heading title="Backup codes" description="Copy these somewhere safe. Each code can only be used once." />
    <Panel><ul class="grid gap-2 font-mono sm:grid-cols-2">{codes.map((code) => <li>{code}</li>)}</ul></Panel>
    <a class="button-secondary" href="/settings/security">Done</a>
  </>)
})
mfaRoutes.delete('/mfa/disable', async (c) => {
  await clearMfa(c.env, c.get('user'))
  return redirect(c, '/settings/security', 'Two-factor authentication disabled.')
})
