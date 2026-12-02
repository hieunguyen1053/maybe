import { Hono } from 'hono'
import { Dialog } from '../components/DS/buttonish'
import { familyToday, first, rows, sql, touchLedger } from '../models/application_record'
import { holdingAverageCosts, holdingRouteKey, holdingRouteParts } from '../models/holding'
import type { Entry } from '../models/ledger'
import { commitAccountWrites } from '../models/sync'
import { currentSecurityPrice } from '../models/security'
import { HoldingsIndex } from '../views/holdings/index'
import { HoldingDrawer } from '../views/holdings/show'
import { Empty } from '../views/layouts/application'
import { Money } from '../../lib/money'
import type { Environment } from '../../config/worker_types'
import { backPath, form, noticePath, redirect, render, type AppContext } from './application_controller'

export const holdingRoutes = new Hono<Environment>()

holdingRoutes.get('/holdings/new', (c) => render(c, 'New holding', <Dialog title="New holding"><Empty>Coming soon...</Empty></Dialog>, 200, { frame:'modal' }))

async function holdingsAccount(c: AppContext, accountId: string) {
  const exists = await first(c.env.DB, 'SELECT id FROM visible_accounts WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)', accountId)
  if (!exists) return
  const compute = c.env.COMPUTE.getByName('report')
  const { accounts } = await compute.report()
  return accounts.find(({ id }) => id === accountId) ?? (await compute.accountsById([accountId]))[0]
}

holdingRoutes.get('/holdings', async (c) => {
  const accountId = c.req.query('account_id')
  if (!accountId) return c.notFound()
  const db = c.env.DB
  const [account, day] = await Promise.all([holdingsAccount(c, accountId), familyToday(db)])
  if (!account) return c.notFound()
  const positions = [...account.holdings].sort((left, right) => {
    if (left.value === null) return right.value === null ? 0 : 1
    if (right.value === null) return -1
    return new Money(right.value).cmp(left.value)
  })
  const averageCosts = await holdingAverageCosts(db, account, positions, day)
  c.header('Cache-Control', 'no-store')
  return c.html(<HoldingsIndex account={account} positions={positions} averageCosts={averageCosts} />)
})

async function findHolding(c: AppContext, key: string, legacyAccountId?: string) {
  const parts = holdingRouteParts(key, legacyAccountId)
  if (!parts) return
  const account = await holdingsAccount(c, parts.accountId)
  const position = account?.holdings.find(({ id }) => id === parts.securityId)
  if (account && position) return { account, position }
}

holdingRoutes.get('/holdings/:id', async (c) => {
  const holding = await findHolding(c, c.req.param('id'), c.req.query('account_id'))
  if (!holding) return c.notFound()
  const { account, position } = holding
  const db = c.env.DB
  const day = await familyToday(db)
  const [costs, trades, marketPrice] = await Promise.all([
    holdingAverageCosts(db, account, [position], day),
    rows<Entry>(db, `SELECT * FROM ledger WHERE account_id=? AND security_id=? AND kind='trade'
      ORDER BY date DESC,created_at DESC,id DESC`, account.id, position.id),
    currentSecurityPrice(db, position.id, day),
  ])
  const action = `/holdings/${encodeURIComponent(holdingRouteKey(account.id, position.id))}`
  return render(c, position.name || position.ticker, <HoldingDrawer action={action} account={account} position={position}
    averageCost={costs.get(position.id) ?? null} marketPrice={marketPrice} trades={trades} locale={c.get('user').family_locale} />, 200, { frame:'drawer' })
})

holdingRoutes.on(['DELETE', 'POST'], '/holdings/:id', async (c) => {
  const data = c.req.method === 'POST' ? await form(c) : {}
  if (c.req.method === 'POST' && data._method !== 'delete') return c.notFound()
  const legacyAccountId = c.req.query('account_id') ?? (typeof data.account_id === 'string' ? data.account_id : undefined)
  const holding = await findHolding(c, c.req.param('id'), legacyAccountId)
  if (!holding) return c.notFound()
  const { account, position } = holding
  const db = c.env.DB
  await commitAccountWrites(db,[
    sql(db, `DELETE FROM entries WHERE id IN (
      SELECT id FROM ledger WHERE account_id=? AND security_id=? AND kind='trade'
    )`,account.id,position.id),
    touchLedger(db),
  ],[account.id],c.env.JOBS)
  const accountPath = `/accounts/${account.id}`
  const message = 'Holding deleted'
  const stream = 'text/vnd.turbo-stream.html'
  if (c.req.header('Accept')?.includes(stream)) {
    return c.html(<turbo-stream action="redirect" target={noticePath(accountPath, message)}><template></template></turbo-stream>, 200,
      { 'Content-Type':stream + '; charset=UTF-8', Vary:'Accept' })
  }
  const previous = backPath(c,accountPath)
  return redirect(c,previous.startsWith('/holdings/')?accountPath:previous,message)
})
