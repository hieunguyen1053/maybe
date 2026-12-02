import { Hono } from 'hono'
import { ActivityEntry } from '../components/UI/account/activity_entry'
import { familyCurrency, familyToday, InputError, rows } from '../models/application_record'
import { allAccounts, deleteEntry, getAccount, saveTrade, saveTransaction, saveTransfer, transactionDetail, updateTradeEntry, type Security } from '../models/ledger'
import { currentSecurityPrice } from '../models/security'
import { activityTypes, TradeModal, type ActivityType, type TradeDraft } from '../views/trades/_form'
import { TradeHeader } from '../views/trades/_header'
import { TradeDrawer, type TradeEdit } from '../views/trades/show'
import { currency, decimal } from '../../lib/money'
import type { Environment } from '../../config/worker_types'
import { backPath, form, noticePath, redirect, render, type AppContext } from './application_controller'

export const tradeRoutes = new Hono<Environment>()
const stream = 'text/vnd.turbo-stream.html'
const streamHeaders = { 'Content-Type': stream + '; charset=UTF-8', Vary:'Accept' }

function activityType(value: string | undefined): ActivityType {
  return activityTypes.find(({ value: key }) => key === value)?.value ?? 'buy'
}

async function tradeContext(c: AppContext, id: string) {
  const db = c.env.DB
  const [entry, today] = await Promise.all([transactionDetail(db, id), familyToday(db)])
  if (entry.kind !== 'trade') throw new InputError('Trade not found.', 404)
  const marketPrice = entry.security_id ? await currentSecurityPrice(db, entry.security_id, today) : null
  return { entry, today, ticker:entry.ticker ?? '', marketPrice }
}

async function newTrade(c: AppContext, draft?: TradeDraft, error?: string) {
  const db = c.env.DB
  const [accounts, securities, today, householdCurrency] = await Promise.all([
    allAccounts(db), rows<Security>(db, 'SELECT * FROM securities ORDER BY ticker,exchange'), familyToday(db), familyCurrency(db),
  ])
  const accountId = c.req.query('account_id')
  const selected = accounts.find(({ id }) => id === accountId)
  const account = selected && ['investment','crypto'].includes(selected.type) ? selected : undefined
  const model = draft ?? { type:activityType(c.req.query('type')), date:today, currency:account?.currency ?? householdCurrency }
  const modal = <TradeModal accounts={accounts} securities={securities} account={account} model={model} error={error} />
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
  const accountId = c.req.query('account_id') || field('account_id')
  const ticker = field('ticker')?.trim() || field('manual_ticker')
  const [symbol, quotedExchange] = ticker?.split('|', 2) ?? []
  const model: TradeDraft = {
    accountId, type:activityType(field('type')), date:field('date') ?? await familyToday(db),
    currency:field('currency') ?? '', qty:field('qty', 'quantity'), price:field('price'), amount:field('amount'),
    security:field('security_id'), ticker:symbol, exchange:field('exchange')?.trim() || quotedExchange, transferAccount:field('transfer_account_id'),
  }

  try {
    const account = await getAccount(db, accountId)
    if (!['investment','crypto'].includes(account.type)) throw new InputError('Select an investment or crypto account.')
    model.currency = currency(model.currency || account.currency)
    if (model.type === 'buy' || model.type === 'sell') {
      await saveTrade(db, {
        account_id:account.id, side:model.type, date:model.date, currency:model.currency, quantity:model.qty, price:model.price,
        security_id:model.security, ticker:model.ticker, exchange:model.exchange,
      })
    } else if ((model.type === 'deposit' || model.type === 'withdrawal') && model.transferAccount) {
      const withdrawal = model.type === 'withdrawal'
      await saveTransfer(db, {
        from_account_id:withdrawal ? account.id : model.transferAccount, to_account_id:withdrawal ? model.transferAccount : account.id,
        date:model.date, amount:model.amount,
      })
    } else {
      const interest = model.type === 'interest'
      const amount = decimal(model.amount).times(model.type === 'withdrawal' ? 1 : -1)
      const name = interest ? 'Interest payment' : amount.lt(0) ? `Deposit to ${account.name}` : `Withdrawal from ${account.name}`
      await saveTransaction(db, { account_id:account.id, name, date:model.date, currency:model.currency, amount:amount.toFixed() })
    }

    const destination = backPath(c, `/accounts/${account.id}`)
    if (c.req.header('Accept')?.includes(stream)) {
      return c.html(<turbo-stream action="redirect" target={noticePath(destination, 'Entry created')}><template></template></turbo-stream>, 200, streamHeaders)
    }
    return redirect(c, destination, 'Entry created')
  } catch (error) {
    if (!(error instanceof InputError) || error.status !== 422 || c.req.header('Accept')?.includes('application/json')) throw error
    return newTrade(c, { ...model, currency:model.currency || await familyCurrency(db) }, error.message)
  }
})

async function destroyTrade(c: AppContext, id: string) {
  const entry = await transactionDetail(c.env.DB, id)
  if (entry.kind !== 'trade') throw new InputError('Trade not found.', 404)
  await deleteEntry(c.env.DB, entry.id)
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
    await updateTradeEntry(c.env.DB, entry, fields)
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
