import { Hono } from 'hono'
import { ActivityEntry } from '../components/UI/account/activity_entry'
import { familyCurrency, familyToday, first, InputError } from '../models/application_record'
import { allAccounts, deleteEntry, transactionDetail, updateTradeEntry, type Account, type Security } from '../models/ledger'
import { currentSecurityPrice } from '../models/security'
import { activityType, createTradeActivity, type TradeDraft } from '../models/trade/create_form'
import { TradeModal } from '../views/trades/_form'
import { TradeHeader } from '../views/trades/_header'
import { TradeDrawer, type TradeEdit } from '../views/trades/show'
import type { Environment } from '../../config/worker_types'
import { backPath, form, noticePath, redirect, render, type AppContext } from './application_controller'

export const tradeRoutes = new Hono<Environment>()
const stream = 'text/vnd.turbo-stream.html'
const streamHeaders = { 'Content-Type': stream + '; charset=UTF-8', Vary:'Accept' }

async function tradeContext(c: AppContext, id: string) {
  const db = c.env.DB
  const [entry, today] = await Promise.all([transactionDetail(db, id), familyToday(db)])
  if (entry.kind !== 'trade') throw new InputError('Trade not found.', 404)
  const marketPrice = entry.security_id ? await currentSecurityPrice(db, entry.security_id, today) : null
  return { entry, today, ticker:entry.ticker ?? '', marketPrice, locale:c.get('user').family_locale }
}

async function newTrade(c: AppContext, draft?: TradeDraft, error?: string) {
  const db = c.env.DB
  const accountId = c.req.query('account_id') || draft?.accountId
  const [account, accounts, security, today, householdCurrency] = await Promise.all([
    accountId ? first<Account>(db,'SELECT * FROM accounts WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)',accountId) : null,
    allAccounts(db),
    draft?.security ? first<Security>(db,'SELECT * FROM securities WHERE id=?',draft.security) : null,
    familyToday(db), familyCurrency(db),
  ])
  const defaultCurrency = account?.currency??householdCurrency
  const model = draft ? {...draft,currency:draft.currency||defaultCurrency,accountId:account?.id??accountId} : { type:activityType(c.req.query('type'))??'buy', date:today, currency:defaultCurrency }
  const modal = <TradeModal accounts={accounts} security={security} account={account??undefined} model={model} error={error} />
  if (error && c.req.header('Turbo-Frame') !== 'modal' && c.req.header('Accept')?.includes(stream)) {
    return c.html(<turbo-stream action="replace" target="modal"><template>{modal}</template></turbo-stream>, 422, streamHeaders)
  }
  return render(c, 'New transaction', modal, error ? 422 : 200, { frame:'modal' })
}

tradeRoutes.get('/trades/new', (c) => newTrade(c))
tradeRoutes.get('/trades/:id', async (c) => {
  const trade = await tradeContext(c, c.req.param('id'))
  return render(c, trade.entry.name, <TradeDrawer {...trade} />, 200, { frame:'drawer' })
})

tradeRoutes.post('/trades', async (c) => {
  const db = c.env.DB
  const data = await form(c)
  function field(name: string, legacy = name) {
    const value = data[`model[${name}]`] ?? data[legacy]
    return typeof value === 'string' ? value : undefined
  }
  const accountId = c.req.query('account_id')
  const rawType = field('type')
  const type = activityType(rawType)
  const ticker = field('ticker')?.trim() || field('manual_ticker')
  const [symbol, quotedExchange] = ticker?.split('|', 2) ?? []
  const model: TradeDraft = {
    accountId, type:type??'buy', date:field('date') ?? await familyToday(db),
    currency:field('currency') ?? '', qty:field('qty', 'quantity'), price:field('price'), amount:field('amount'),
    security:field('security_id'), ticker:symbol, exchange:field('exchange')?.trim() || quotedExchange, transferAccount:field('transfer_account_id'),
  }

  try {
    if (!accountId) throw new InputError('Account not found.',404)
    if (rawType!==undefined && !type) throw new InputError('Select a valid transaction type.')
    const savedAccountId = await createTradeActivity(db,model,c.env.JOBS)
    const destination = backPath(c, `/accounts/${savedAccountId}`)
    if (c.req.header('Accept')?.includes(stream)) {
      return c.html(<turbo-stream action="redirect" target={noticePath(destination, 'Entry created')}><template></template></turbo-stream>, 200, streamHeaders)
    }
    return redirect(c, destination, 'Entry created')
  } catch (error) {
    if (!(error instanceof InputError) || error.status !== 422 || c.req.header('Accept')?.includes('application/json')) throw error
    return newTrade(c,model,error.message)
  }
})

async function destroyTrade(c: AppContext, id: string) {
  const entry = await transactionDetail(c.env.DB, id)
  if (entry.kind !== 'trade') throw new InputError('Trade not found.', 404)
  await deleteEntry(c.env.DB,entry.id,c.env.JOBS)
  return redirect(c, backPath(c, `/accounts/${entry.account_id}`), 'Entry deleted')
}

tradeRoutes.on(['PUT', 'PATCH', 'POST'], '/trades/:id', async (c) => {
  const id = c.req.param('id')
  const data = await form(c)
  if (data._method === 'delete') return destroyTrade(c, id)
  const entry = await transactionDetail(c.env.DB, id)
  if (entry.kind !== 'trade') throw new InputError('Trade not found.', 404)
  const excluded = data['entry[excluded]'] ?? data['entry[excluded_default]']
  const fields = {
    name:data['entry[name]'], date:data['entry[date]'], currency:data['entry[currency]'], notes:data['entry[notes]'],
    amount:data['entry[amount]'], nature:data['entry[nature]'], quantity:data['entry[entryable_attributes][qty]'],
    price:data['entry[entryable_attributes][price]'], tradeId:data['entry[entryable_attributes][id]'],
    excluded:Array.isArray(excluded) ? excluded.at(-1) : excluded,
  }
  try {
    await updateTradeEntry(c.env.DB,entry,fields,c.env.JOBS)
  } catch (error) {
    if (!(error instanceof InputError) || error.status !== 422 || c.req.header('Accept')?.includes('application/json')) throw error
    const trade = await tradeContext(c, id)
    const draft = Object.fromEntries(Object.entries(fields).filter(([, value]) => typeof value === 'string')) as TradeEdit
    return render(c, entry.name, <TradeDrawer {...trade} draft={draft} error={error.message} />, 422, { frame:'drawer' })
  }
  if (c.req.header('Accept')?.includes(stream)) {
    const trade = await tradeContext(c, id)
    return c.html(<>
      <turbo-stream action="replace" target={`header_entry_${id}`}><template><TradeHeader {...trade} /></template></turbo-stream>
      <turbo-stream action="replace" target={`entry_${id}`}><template><ActivityEntry entry={trade.entry} /></template></turbo-stream>
    </>, 200, streamHeaders)
  }
  return redirect(c, backPath(c, `/accounts/${entry.account_id}`), 'Entry updated')
})

tradeRoutes.delete('/trades/:id', (c) => destroyTrade(c, c.req.param('id')))
tradeRoutes.post('/trades/:id/delete', (c) => destroyTrade(c, c.req.param('id')))
