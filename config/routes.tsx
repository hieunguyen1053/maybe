import { Hono } from 'hono'
import { raw } from 'hono/html'
import { bodyLimit } from 'hono/body-limit'
import { NONCE, secureHeaders } from 'hono/secure-headers'
import { api } from '../app/controllers/api/v1/routes'
import { mcp } from '../app/controllers/mcp/routes'
import { auth, emailAddress, finishWebLogin, hasMfaChallenge, sameOrigin, signedIn, signOut, startWebLogin } from '../app/controllers/concerns/authentication'
import { familyExportRoutes } from '../app/controllers/family_exports_controller'
import { holdingRoutes } from '../app/controllers/holdings_controller'
import { onboardingRoutes } from '../app/controllers/onboardings_controller'
import { importWorkflow } from '../app/controllers/import/workflow'
import { importUploadRoutes } from '../app/controllers/import/uploads_controller'
import { importConfigurationRoutes } from '../app/controllers/import/configurations_controller'
import { importCleanRoutes } from '../app/controllers/import/cleans_controller'
import { importConfirmRoutes } from '../app/controllers/import/confirms_controller'
import { importMappingRoutes } from '../app/controllers/import/mappings_controller'
import { importRowRoutes } from '../app/controllers/import/rows_controller'
import { importRoutes } from '../app/controllers/imports_controller'
import { ruleRoutes } from '../app/controllers/rules_controller'
import { first, InputError, optional, sql } from '../app/models/application_record'
import { accountRoutes } from '../app/controllers/accounts_controller'
import { ledgerUpdateRoutes, publishLedgerUpdate } from '../app/controllers/ledger_updates_controller'
import { accountableSparklineRoutes } from '../app/controllers/accountable_sparklines_controller'
import { depositoryRoutes } from '../app/controllers/depositories_controller'
import { investmentRoutes } from '../app/controllers/investments_controller'
import { cryptoRoutes } from '../app/controllers/cryptos_controller'
import { otherAssetRoutes } from '../app/controllers/other_assets_controller'
import { otherLiabilityRoutes } from '../app/controllers/other_liabilities_controller'
import { loanRoutes } from '../app/controllers/loans_controller'
import { creditCardRoutes } from '../app/controllers/credit_cards_controller'
import { vehicleRoutes } from '../app/controllers/vehicles_controller'
import { propertyRoutes } from '../app/controllers/properties_controller'
import { transactionRoutes } from '../app/controllers/transactions_controller'
import { bulkUpdateRoutes } from '../app/controllers/transactions/bulk_updates_controller'
import { bulkDeletionRoutes } from '../app/controllers/transactions/bulk_deletions_controller'
import { transferMatchRoutes } from '../app/controllers/transfer_matches_controller'
import { transferRoutes } from '../app/controllers/transfers_controller'
import { budgetRoutes } from '../app/controllers/budgets_controller'
import { budgetCategoryRoutes } from '../app/controllers/budget_categories_controller'
import { categoryRoutes } from '../app/controllers/categories_controller'
import { securityRoutes } from '../app/controllers/securities_controller'
import { tradeRoutes } from '../app/controllers/trades_controller'
import { valuationRoutes } from '../app/controllers/valuations_controller'
import { pages } from '../app/controllers/pages_controller'
import { currencies } from '../app/controllers/currencies_controller'
import { form, redirect, render } from '../app/controllers/application_controller'
import { queueJobs, scheduleJobs } from '../app/jobs/application_job'
import { settingsWeb } from '../app/controllers/settings/routes'
import type { Bindings, Environment, JobMessage } from './worker_types'
import { Heading, Notice, Panel } from '../app/views/layouts/application'
import { VerifyMfa } from '../app/views/mfa/verify'
import { Login } from '../app/views/sessions/new'

export { FinanceCompute } from '../app/services/finance_compute'

const app = new Hono<Environment>()
app.use('*', async (c, next) => { NONCE(c, 'style-src'); return next() })
app.use('*', secureHeaders({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'none'"],
    frameAncestors: ["'none'"], formAction: ["'self'"],
    imgSrc: ["'self'", 'https:', 'data:'], workerSrc: ["'self'", 'blob:'],
    scriptSrc: ["'self'"], styleSrc: ["'self'", NONCE], styleSrcAttr: ["'unsafe-inline'"],
    connectSrc: ["'self'",(c)=>{
      const url = new URL(c.req.url)
      return `${url.protocol==='https:'?'wss:':'ws:'}//${url.host}`
    }],
  },
  referrerPolicy: 'same-origin',
}))
app.use('*', bodyLimit({
  maxSize: 400_000,
  onError: () => { throw new InputError('Request is too large.', 413) },
}))
app.use('*',async(c,next)=>{
  await next()
  if (!['GET','HEAD','OPTIONS'].includes(c.req.method) && c.get('user') && c.req.path!=='/mcp') {
    c.executionCtx.waitUntil(publishLedgerUpdate(c.env))
  }
})

app.get('/manifest', (c) => c.json({
  name: 'iFinance', short_name: 'iFinance',
  icons: [
    { src: '/ifinance-logo.svg', type: 'image/svg+xml', sizes: '120x120', purpose: 'any' },
    { src: '/ifinance-logo.svg', type: 'image/svg+xml', sizes: '120x120', purpose: 'maskable' },
  ],
  start_url: '/', display: 'standalone', display_override: ['fullscreen','minimal-ui'], scope: '/',
  description: 'iFinance is your personal finance app.', theme_color: '#F9F9F9', background_color: '#F9F9F9',
}))
app.get('/service-worker', (c) => c.body('', 200, { 'Content-Type': 'text/javascript' }))
app.get('/up', async (c) => {
  await first(c.env.DB, 'SELECT revision FROM ledger_revision WHERE id=1')
  return c.json({ ok: true })
})
const allowedNext = (value: unknown) => typeof value === 'string' && /^\/oauth\/authorize\?[^\r\n]*$/.test(value) && value.length < 1500 ? value : undefined
function login(c: Parameters<typeof render>[0], message?: string, status: 200 | 401 | 422 | 429 = 200, next?: string) {
  c.header('Cache-Control', 'no-store')
  return c.html(<>{raw('<!doctype html>')}<Login message={message} next={next} nonce={c.get('secureHeadersNonce')} /></>, status)
}
app.get('/sessions/new', (c) => login(c, undefined, 200, allowedNext(c.req.query('next'))))
app.post('/sessions', sameOrigin, async (c) => {
  const body = await form(c)
  const next = allowedNext(body.next)
  try {
    const verifying = await startWebLogin(c, body, next)
    return redirect(c, verifying ? '/mfa/verify' : next ?? '/')
  } catch (error) {
    if (error instanceof InputError) return login(c, error.status === 429 ? 'Too many attempts. Try again later.' : 'Invalid email or password.', error.status === 429 ? 429 : error.status === 401 ? 401 : 422, next)
    throw error
  }
})
app.get('/mfa/verify', async (c) => {
  c.header('Cache-Control', 'no-store')
  if (!await hasMfaChallenge(c)) return redirect(c, '/sessions/new')
  return c.html(<>{raw('<!doctype html>')}<VerifyMfa nonce={c.get('secureHeadersNonce')} /></>)
})
app.post('/mfa/verify', sameOrigin, async (c) => {
  const body = await form(c)
  try { return redirect(c, await finishWebLogin(c, body.code)) }
  catch (error) {
    if (!(error instanceof InputError)) throw error
    if (error.status === 401) return redirect(c, '/sessions/new')
    c.header('Cache-Control', 'no-store')
    return c.html(<>{raw('<!doctype html>')}<VerifyMfa notice={error.message} nonce={c.get('secureHeadersNonce')} /></>, error.status)
  }
})
app.on(['DELETE', 'POST'], '/sessions/:id', sameOrigin, async (c) => {
  await signOut(c)
  return redirect(c, '/sessions/new')
})

app.route('/', auth)
app.route('/', api)
app.route('/', mcp)
for (const path of ['/', '/onboarding', '/onboarding/*', '/accounts/*', '/transactions/*', '/transfers/*', '/budgets/*', '/categories/*', '/category/*',
  '/tags/*', '/family_merchants/*', '/investments/*', '/holdings', '/holdings/*', '/trades/*', '/valuations/*', '/securities/*',
  '/security_prices/*', '/exchange_rates/*', '/rules/*', '/imports/*', '/settings/*', '/family_exports/*', '/oauth/authorize', '/users/:id', '/users/*', '/current_session', '/changelog', '/feedback',
  '/depositories/*', '/properties/*', '/vehicles/*', '/credit_cards/*', '/loans/*', '/cryptos/*', '/other_assets/*', '/other_liabilities/*',
  '/accountable_sparklines/*', '/currencies/*', '/mfa/new', '/mfa', '/mfa/disable', '/password/edit', '/password', '/oauth/applications', '/oauth/applications/*',
  '/oauth/authorized_applications', '/oauth/authorized_applications/*']) {
app.use(path, signedIn, sameOrigin)
}
app.put('/current_session', async (c) => {
  const body = await form(c)
  const tab = body['current_session[tab_value]']
  if (body['current_session[tab_key]'] === 'account_sidebar_tab' && typeof tab === 'string' && ['asset', 'liability', 'all'].includes(tab)) {
    await sql(c.env.DB, "UPDATE sessions SET settings=json_set(settings, '$.account_sidebar_tab', ?) WHERE digest=?", tab, c.get('sessionDigest')).run()
  }
  return c.body(null, 200)
})

app.patch('/users/:id', async (c) => {
  const user = c.get('user')
  if (c.req.param('id') !== user.id) return c.notFound()
  const body = await form(c)
  const rawEmail=body['user[email]']??body.email
  const rawFirstName=body['user[first_name]']??body.first_name
  const rawLastName=body['user[last_name]']??body.last_name
  const email=typeof rawEmail==='string'?emailAddress(rawEmail):user.email
  if(typeof rawEmail==='string') {
    if(email!==user.email&&await first(c.env.DB,'SELECT id FROM users WHERE email=? COLLATE NOCASE AND id<>?',email,user.id))
      throw new InputError('An account already uses this email.',409)
  }
  let firstName=user.first_name??null,lastName=user.last_name??null
  if(typeof rawFirstName==='string') firstName=optional(rawFirstName,'First name',120)
  if(typeof rawLastName==='string') lastName=optional(rawLastName,'Last name',120)
  const profileUpdated=typeof rawEmail==='string'||typeof rawFirstName==='string'||typeof rawLastName==='string'
  if(profileUpdated) {
    const name=[firstName,lastName].filter((part):part is string=>Boolean(part)).join(' ')||email
    await sql(c.env.DB,'UPDATE users SET name=?,first_name=?,last_name=?,email=? WHERE id=?',name,firstName,lastName,email,user.id).run()
  }
  const raw = body['user[show_sidebar]']
  const theme = body['user[theme]']
  if (raw === 'true' || raw === 'false') await sql(c.env.DB, 'UPDATE users SET show_sidebar=? WHERE id=?', Number(raw === 'true'), user.id).run()
  if (theme === 'system' || theme === 'light' || theme === 'dark') await sql(c.env.DB, 'UPDATE users SET theme=? WHERE id=?', theme, user.id).run()
  if(profileUpdated&&c.req.header('accept')?.includes('application/json')) return c.body(null,200)
  if(profileUpdated) {
    const destination=body['user[redirect_to]']??body.redirect_to
    const target=destination==='home'?'/':destination==='preferences'?'/settings/preferences':
      destination==='goals'?'/onboarding/goals':destination==='trial'?'/onboarding/trial':'/settings/profile'
    return redirect(c,target,'Profile saved.')
  }
  return c.body(null, 200)
})
app.on(['PATCH','POST'],'/users/:id/rule_prompt_settings',async(c)=>{
  const user=c.get('user')
  if(c.req.param('id')!==user.id) return c.notFound()
  const data=await form(c)
  const disabled=data['user[rule_prompts_disabled]']
  const values=Array.isArray(disabled)?disabled:[disabled]
  const dismissed=typeof data['user[rule_prompt_dismissed_at]']==='string'
  if(dismissed) await sql(c.env.DB,'UPDATE users SET rule_prompt_dismissed_at=?,rule_prompts_disabled=? WHERE id=?',
    new Date().toISOString(),Number(values.includes('1')),user.id).run()
  return redirect(c,'/transactions')
})
app.get('/privacy', (c) => render(c, 'Privacy Policy', <><Heading title="Privacy Policy" /><p>Your household data is stored in your iFinance instance.</p></>))
app.get('/terms', (c) => render(c, 'Terms of Service', <><Heading title="Terms of Service" /><p>iFinance is self-hosted software distributed under the AGPLv3.</p></>))
app.get('/changelog', (c) => render(c, 'Changelog', <><Heading title="Changelog" /><a class="link" href="https://github.com/maybe-finance/maybe/releases/tag/v0.6.0">Maybe Finance v0.6.0</a></>))
app.get('/feedback', (c) => render(c, 'Feedback', <><Heading title="Feedback" /><p>Contact the administrator of this iFinance instance.</p></>))
app.route('/', pages)
app.route('/', onboardingRoutes)
app.route('/', currencies)
app.route('/', accountRoutes)
app.route('/', ledgerUpdateRoutes)
app.route('/', accountableSparklineRoutes)
app.route('/', depositoryRoutes)
app.route('/', investmentRoutes)
app.route('/', cryptoRoutes)
app.route('/', otherAssetRoutes)
app.route('/', otherLiabilityRoutes)
app.route('/', loanRoutes)
app.route('/', creditCardRoutes)
app.route('/', vehicleRoutes)
app.route('/', propertyRoutes)
app.route('/', bulkUpdateRoutes)
app.route('/', bulkDeletionRoutes)
app.route('/', transactionRoutes)
app.route('/', transferMatchRoutes)
app.route('/', transferRoutes)
app.route('/', budgetRoutes)
app.route('/', budgetCategoryRoutes)
app.route('/', categoryRoutes)
app.route('/', securityRoutes)
app.route('/', holdingRoutes)
app.route('/', tradeRoutes)
app.route('/', valuationRoutes)
app.route('/', familyExportRoutes)
app.route('/', importWorkflow)
app.route('/', importUploadRoutes)
app.route('/', importConfigurationRoutes)
app.route('/', importCleanRoutes)
app.route('/', importConfirmRoutes)
app.route('/', importMappingRoutes)
app.route('/', importRowRoutes)
app.route('/', importRoutes)
app.route('/', ruleRoutes)
app.route('/', settingsWeb)

app.notFound((c) => {
  if (c.req.path.startsWith('/api/')) return c.json({ error: 'not_found', message: 'Route not found' }, 404)
  return render(c, 'Not found', <><Heading title="Page not found" /><a href="/" class="link">Back to Home</a></>, 404)
})
app.onError((error, c) => {
  let known = error instanceof InputError ? error : undefined
  if (error instanceof SyntaxError) known = new InputError('Invalid request data.', 400)
  if (error.message.includes('UNIQUE constraint failed') || error.message.includes('FOREIGN KEY constraint failed'))
    known = new InputError('This record already exists or is currently in use.', 409)
  const status = known?.status ?? 500
  const message = known?.message ?? 'Unable to complete the request. Try again.'
  if (!known) console.error('Unhandled request error', { name: error.name, path: c.req.path, message: error.message.slice(0, 200) })
  if (c.req.path.startsWith('/api/') || c.req.header('accept')?.includes('application/json')) {
    const names: Record<number, string> = { 400: 'bad_request', 401: 'unauthorized', 403: 'forbidden', 404: 'not_found', 409: 'conflict', 422: 'validation_failed', 500: 'internal_server_error' }
    return c.json({ error: names[status] ?? 'request_failed', message, ...(status === 422 ? { errors: [message] } : {}) }, status)
  }
  const referrer = c.req.header('referer')
  let back = '/'
  if (referrer) {
    try { const url = new URL(referrer); if (url.origin === new URL(c.req.url).origin) back = url.pathname + url.search } catch {}
  }
  return render(c, 'Unable to complete the request', <><Heading title="Unable to complete the request" />
    <Panel><Notice message={message} error /><div class="mt-4"><a class="button-secondary" href={back}>Go back</a></div></Panel></>, status)
})

export default {
  fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname.startsWith('/api/v1/') && url.pathname.endsWith('.json')) {
      url.pathname = url.pathname.slice(0, -5)
      return app.fetch(new Request(url, request), env, ctx)
    }
    if (url.pathname.startsWith('/currencies/') && url.pathname.endsWith('.json')) {
      url.pathname = url.pathname.slice(0, -5)
      return app.fetch(new Request(url, request), env, ctx)
    }
    if (/\.[a-z0-9]{1,8}$/i.test(url.pathname)) return env.ASSETS.fetch(request)
    return app.fetch(request, env, ctx)
  },
  async queue(batch,env,ctx) {
    try { await queueJobs(batch,env) } finally { ctx.waitUntil(publishLedgerUpdate(env)) }
  },
  scheduled: (_event, env, ctx) => ctx.waitUntil(scheduleJobs(env)),
} satisfies ExportedHandler<Bindings, JobMessage>
