import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { NONCE, secureHeaders } from 'hono/secure-headers'
import { api } from '../app/controllers/api/v1/routes'
import { mcp } from '../app/controllers/mcp/routes'
import { sameOrigin, signedIn } from '../app/controllers/concerns/authentication'
import { familyExportRoutes } from '../app/controllers/family_exports_controller'
import { currentSessionRoutes } from '../app/controllers/current_sessions_controller'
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
import { first, InputError } from '../app/models/application_record'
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
import { transactionCategoryRoutes } from '../app/controllers/transaction_categories_controller'
import { bulkUpdateRoutes } from '../app/controllers/transactions/bulk_updates_controller'
import { bulkDeletionRoutes } from '../app/controllers/transactions/bulk_deletions_controller'
import { transferMatchRoutes } from '../app/controllers/transfer_matches_controller'
import { transferRoutes } from '../app/controllers/transfers_controller'
import { budgetRoutes } from '../app/controllers/budgets_controller'
import { budgetCategoryRoutes } from '../app/controllers/budget_categories_controller'
import { categoryRoutes } from '../app/controllers/categories_controller'
import { tagRoutes } from '../app/controllers/tags_controller'
import { familyMerchantRoutes } from '../app/controllers/family_merchants_controller'
import { securityRoutes } from '../app/controllers/securities_controller'
import { tradeRoutes } from '../app/controllers/trades_controller'
import { valuationRoutes } from '../app/controllers/valuations_controller'
import { pages } from '../app/controllers/pages_controller'
import { currencies } from '../app/controllers/currencies_controller'
import { render } from '../app/controllers/application_controller'
import { queueJobs, scheduleJobs } from '../app/jobs/application_job'
import { settingsWeb } from '../app/controllers/settings/routes'
import { authorizationRoutes } from '../app/controllers/doorkeeper/authorizations_controller'
import { applicationRoutes } from '../app/controllers/doorkeeper/applications_controller'
import { authorizedApplicationRoutes } from '../app/controllers/doorkeeper/authorized_applications_controller'
import { tokenRoutes } from '../app/controllers/doorkeeper/tokens_controller'
import { userRoutes } from '../app/controllers/users_controller'
import { impersonationRoutes } from '../app/controllers/impersonation_sessions_controller'
import { mfaRoutes } from '../app/controllers/mfa_controller'
import { sessionRoutes } from '../app/controllers/sessions_controller'
import { passwordRoutes } from '../app/controllers/passwords_controller'
import type { Bindings, Environment, JobMessage } from './worker_types'
import { Heading, Notice, Panel } from '../app/views/layouts/application'
import pwaServiceWorker from '../app/views/pwa/service-worker-source.txt?raw'

export { FinanceCompute } from '../app/services/finance_compute'

const app = new Hono<Environment>()
app.use('/oauth/authorize/native',async(c,next)=>{
  await next()
  c.header('Referrer-Policy','no-referrer')
})
app.use('*', async (c, next) => { NONCE(c, 'style-src'); return next() })
app.use('*', secureHeaders({
  contentSecurityPolicy: {
    defaultSrc: ["'self'"], objectSrc: ["'none'"], baseUri: ["'none'"],
    frameAncestors: ["'none'"], formAction: ["'self'"],
    imgSrc: ["'self'", 'https:', 'data:', 'blob:'], workerSrc: ["'self'", 'blob:'],
    mediaSrc: ["'self'",'https://github.com','https://private-user-images.githubusercontent.com','https://user-images.githubusercontent.com'],
    scriptSrc: ["'self'"], styleSrc: ["'self'", NONCE], styleSrcAttr: ["'unsafe-inline'"],
    connectSrc: ["'self'",(c)=>{
      const url = new URL(c.req.url)
      return `${url.protocol==='https:'?'wss:':'ws:'}//${url.host}`
    }],
  },
  referrerPolicy: 'same-origin',
}))
const standardBodyLimit=bodyLimit({
  maxSize: 400_000,
  onError: () => { throw new InputError('Request is too large.', 413) },
})
app.use('*',async(c,next)=>{
  const avatarUpload=['POST','PUT','PATCH'].includes(c.req.method)&&/^\/users\/[^/]+$/.test(c.req.path)&&
    (c.req.header('content-type')??'').toLowerCase().includes('multipart/form-data')
  if(avatarUpload) return next()
  return standardBodyLimit(c,next)
})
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
app.get('/service-worker', (c) => c.body(pwaServiceWorker, 200, { 'Content-Type': 'text/javascript' }))
app.get('/recede_historical_location',(c)=>c.html('Going back…'))
app.get('/resume_historical_location',(c)=>c.html('Staying put…'))
app.get('/refresh_historical_location',(c)=>c.html('Refreshing…'))
app.get('/up', async (c) => {
  await first(c.env.DB, 'SELECT revision FROM ledger_revision WHERE id=1')
  return c.json({ ok: true })
})
app.route('/', tokenRoutes)
app.route('/', api)
app.route('/', mcp)
for (const path of ['/', '/onboarding', '/onboarding/*', '/accounts/*', '/transactions/*', '/transfers/*', '/budgets/*', '/categories/*', '/category/*',
  '/tags/*', '/family_merchants/*', '/investments/*', '/holdings', '/holdings/*', '/trades/*', '/valuations/*', '/securities/*',
  '/security_prices/*', '/exchange_rates/*', '/rules/*', '/imports/*', '/settings/*', '/family_exports/*', '/oauth/authorize', '/oauth/authorize/native', '/users/:id', '/users/*', '/current_session', '/changelog', '/feedback',
  '/depositories/*', '/properties/*', '/vehicles/*', '/credit_cards/*', '/loans/*', '/cryptos/*', '/other_assets/*', '/other_liabilities/*',
  '/accountable_sparklines/*', '/currencies/*', '/mfa/new', '/mfa', '/mfa/disable', '/password/edit', '/password', '/oauth/applications', '/oauth/applications/*',
  '/impersonation_sessions', '/impersonation_sessions/*',
  '/oauth/authorized_applications', '/oauth/authorized_applications/*']) {
app.use(path, signedIn, sameOrigin)
}
app.route('/', currentSessionRoutes)

app.get('/privacy', (c) => c.redirect('https://maybefinance.com/privacy',301))
app.get('/terms', (c) => c.redirect('https://maybefinance.com/tos',301))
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
app.route('/', transactionCategoryRoutes)
app.route('/', transactionRoutes)
app.route('/', transferMatchRoutes)
app.route('/', transferRoutes)
app.route('/', budgetRoutes)
app.route('/', budgetCategoryRoutes)
app.route('/', categoryRoutes)
app.route('/', tagRoutes)
app.route('/', familyMerchantRoutes)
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
app.route('/', userRoutes)
app.route('/', sessionRoutes)
app.route('/', impersonationRoutes)
app.route('/', passwordRoutes)
app.route('/', mfaRoutes)
app.route('/', settingsWeb)
app.route('/', applicationRoutes)
app.route('/', authorizationRoutes)
app.route('/', authorizedApplicationRoutes)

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
    if (/^\/oauth\/(?:authorized_applications(?:\/[^/]+)?|applications(?:\/(?!new\.json$)[^/]+)?|token(?:\/info)?|revoke|introspect)\.json$/.test(url.pathname)) {
      url.pathname = url.pathname.slice(0,-5)
      const json = new Request(url,request)
      json.headers.set('Accept','application/json')
      return app.fetch(json,env,ctx)
    }
    if (/\.[a-z0-9]{1,8}$/i.test(url.pathname)) return env.ASSETS.fetch(request)
    return app.fetch(request, env, ctx)
  },
  async queue(batch,env,ctx) {
    try { await queueJobs(batch,env) } finally { ctx.waitUntil(publishLedgerUpdate(env)) }
  },
  scheduled: (_event, env, ctx) => ctx.waitUntil(scheduleJobs(env).finally(()=>publishLedgerUpdate(env))),
} satisfies ExportedHandler<Bindings, JobMessage>
