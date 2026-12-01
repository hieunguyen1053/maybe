import { DurableObject } from 'cloudflare:workers'
import { date, first, rows, sql, today } from '../models/application_record'
import { allAccounts, type Account, type Entry } from '../models/ledger'
import { Money } from '../../lib/money'
import { periodDays, periodStart, type PeriodKey } from '../models/period'
import { hashPassword, verifyPassword } from '../models/user/password.mjs'
import { writeFamilyExport } from '../jobs/family_data_export_job'
import type { Bindings } from '../../config/worker_types'

type Rate = { from_currency: string; to_currency: string; date: string; rate: string }
type Price = { price: string; date: string; security_id: string; ticker: string; name: string; currency: string }
export type AccountBalance = Account & {
  balance: string
  cash: string
  converted: string | null
  pricesMissing: string[]
  holdings: { id: string; ticker: string; name: string; quantity: string; price: string | null; currency: string; value: string | null }[]
}
export type Dashboard = {
  assets: string; liabilities: string; net: string; income: string; expenses: string
  missing: string[]; accounts: AccountBalance[]; trends: { date: string; value: string }[]
  spent: Record<string, string>
  earned: Record<string, string>
}
const zero = () => new Money(0)
type Decimal = ReturnType<typeof zero>

function exchange(rates: Map<string, string>, amount: Decimal, from: string, to: string, day: string) {
  if (from === to || amount.isZero()) return amount
  const direct = rates.get(`${from}:${to}:${day}`)
  return direct ? amount.times(direct) : amount
}

async function allLedger(db: D1Database, end: string) {
  const entries: Entry[] = []
  let cursor = ''
  for (;;) {
    const chunk = await rows<Entry>(db, 'SELECT * FROM ledger WHERE id > ? AND date <= ? ORDER BY id LIMIT 1500', cursor, end)
    entries.push(...chunk)
    if (chunk.length < 1500) return entries
    cursor = chunk[chunk.length - 1].id
  }
}

function dateBefore(day: string, days: number) {
  const value = new Date(day + 'T00:00:00Z')
  value.setUTCDate(value.getUTCDate() - days)
  return value.toISOString().slice(0, 10)
}

async function calculate(db: D1Database, day: string, month?: string, period: PeriodKey = 'last_30_days', flowPeriod?: PeriodKey, accountId?: string): Promise<Dashboard> {
  const end = month ? dateBefore(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)).toISOString().slice(0, 10), 1) : day
  const balanceDay = end > day ? day : end
  const start = flowPeriod ? periodStart(day, flowPeriod) : (month ?? day.slice(0, 7)) + '-01'
  const [accounts, entries, rates, prices] = await Promise.all([
    allAccounts(db),
    allLedger(db, end),
    rows<Rate>(db, 'SELECT * FROM market_rates WHERE date <= ?', end),
    rows<Price>(db, `SELECT p.*, s.ticker, s.name, s.currency FROM market_prices p
      JOIN securities s ON s.id = p.security_id WHERE p.date <= ?
      UNION ALL SELECT NULL, NULL, id, ticker, name, currency FROM securities ORDER BY date DESC`, end),
  ])
  const ratesByKey = new Map(rates.map((rate) => [[rate.from_currency, rate.to_currency, rate.date].join(':'), rate.rate]))
  const securities = new Map(prices.map((price) => [price.security_id, { ticker: price.ticker, name:price.name, currency: price.currency }]))
  const pricesBySecurity = new Map<string, Price[]>()
  for (const price of prices) {
    if (!price.date) continue
    const history = pricesBySecurity.get(price.security_id)
    if (history) history.push(price)
    else pricesBySecurity.set(price.security_id, [price])
  }
  const byAccount = new Map<string, Entry[]>()
  for (const entry of entries) {
    const existing = byAccount.get(entry.account_id)
    if (existing) existing.push(entry)
    else byAccount.set(entry.account_id, [entry])
  }
  const sortedByAccount = new Map([...byAccount].map(([id, list]) => [id, list.sort((a, b) =>
    a.date.localeCompare(b.date) || Number(a.kind === 'valuation') - Number(b.kind === 'valuation') ||
    a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))]))

  function holdingValue(id: string, qty: Decimal, accountCurrency: string, day: string) {
    const price = pricesBySecurity.get(id)?.find((item) => item.date <= day)
    return { price, amount: price ? exchange(ratesByKey, qty.times(price.price), price.currency, accountCurrency, day) : null }
  }

  function balance(account: Account, asOf: string): AccountBalance {
    let total = account.opening_date <= asOf ? new Money(account.opening_balance) : zero()
    const nonCash = ['property', 'vehicle', 'other_asset', 'loan', 'other_liability'].includes(account.type)
    const units = new Map<string, Decimal>()
    const missing = new Set<string>()
    const activeEntries = sortedByAccount.get(account.id) ?? []
    for (const entry of activeEntries) {
      if (entry.date > asOf) break
      if (entry.kind === 'trade' && entry.security_id && entry.quantity)
        units.set(entry.security_id, (units.get(entry.security_id) ?? zero()).plus(entry.quantity))
      if (entry.date < account.opening_date) continue
      if (entry.kind === 'valuation') {
        total = new Money(entry.amount)
        missing.clear()
        for (const [id, qty] of units) {
          if (qty.isZero()) continue
          const { amount } = holdingValue(id, qty, account.currency, entry.date)
          if (amount) total = total.minus(amount)
          else missing.add(securities.get(id)?.ticker ?? id)
        }
        continue
      }
      const converted = exchange(ratesByKey, new Money(entry.amount), entry.currency, account.currency, entry.date)
      if (nonCash && account.type !== 'loan') continue
      total = account.classification === 'liability' ? total.plus(converted) : total.minus(converted)
    }
    let value = total
    const holdings: AccountBalance['holdings'] = []
    for (const [id, qty] of units) {
      if (qty.isZero()) continue
      const security = securities.get(id)
      if (!security) continue
      const { price, amount: holdingTotal } = holdingValue(id, qty, account.currency, asOf)
      holdings.push({ id, ticker: security.ticker, name:security.name, quantity: qty.toFixed(),
        price: price?.price ?? null, value: holdingTotal?.toFixed() ?? null, currency: account.currency })
      if (holdingTotal) value = value.plus(holdingTotal)
      else missing.add(security.ticker)
    }
    const inVnd = exchange(ratesByKey, value, account.currency, 'VND', asOf)
    return { ...account, balance: value.toFixed(), cash: nonCash ? '0' : total.toFixed(), converted: inVnd.toFixed(), pricesMissing: [...missing], holdings }
  }

  let assets = zero()
  let liabilities = zero()
  let income = zero()
  let expenses = zero()
  const spent: Record<string, string> = {}
  const earned: Record<string, string> = {}
  const missing = new Set<string>()
  const balances = accounts.map((account) => balance(account, balanceDay))
  const activeIds = new Set(balances.filter((account) => account.active).map((account) => account.id))
  for (const account of balances.filter((account) => account.active)) {
    if (account.classification === 'asset') assets = assets.plus(account.converted ?? 0)
    else liabilities = liabilities.plus(account.converted ?? 0)
    for (const reason of account.pricesMissing) missing.add(`${account.name}: ${reason}`)
  }
  const accountsById = new Map(accounts.map((account) => [account.id, account]))
  const receivingLoans = new Set(entries.filter((entry) => entry.transfer_id && entry.amount.startsWith('-') &&
    accountsById.get(entry.account_id)?.type === 'loan').map((entry) => entry.transfer_id))
  for (const entry of entries) {
    const debtPayment = entry.transfer_id && !entry.amount.startsWith('-') && receivingLoans.has(entry.transfer_id)
    if ((entry.kind !== 'transaction' && !debtPayment) || entry.excluded || entry.date < start || !activeIds.has(entry.account_id))
      continue
    const converted = exchange(ratesByKey, new Money(entry.amount), entry.currency, 'VND', entry.date)
    if (converted.isNegative()) {
      income = income.plus(converted.abs())
      const id = entry.category_id ?? 'uncategorized'
      earned[id] = new Money(earned[id] ?? 0).plus(converted.abs()).toFixed()
    } else {
      expenses = expenses.plus(converted)
      const id = entry.category_id ?? 'uncategorized'
      spent[id] = new Money(spent[id] ?? 0).plus(converted).toFixed()
    }
  }
  const chartAccounts = accounts.filter((a) => accountId ? a.id === accountId : a.active)
  const trends = month ? [] : periodDays(day, period).map((date) => {
    const value = chartAccounts.reduce((sum, a) => {
      const snapshot = balance(a, date)
      if (accountId) return sum.plus(snapshot.balance)
      return a.classification === 'asset' ? sum.plus(snapshot.converted ?? 0) : sum.minus(snapshot.converted ?? 0)
    }, zero())
    return { date, value: value.toFixed() }
  })
  return { assets: assets.toFixed(), liabilities: liabilities.toFixed(), net: assets.minus(liabilities).toFixed(),
    income: income.toFixed(), expenses: expenses.toFixed(), missing: [...missing].slice(0, 100), accounts: balances, trends, spent, earned }
}

export class FinanceCompute extends DurableObject<Bindings> {
  private passwordWork: Promise<unknown> = Promise.resolve()
  private refresh?: Promise<Dashboard>

  hash(password: string): Promise<string> {
    return this.passwordTask(() => hashPassword(password))
  }

  verify(password: string, hash: string): Promise<boolean> {
    return this.passwordTask(() => verifyPassword(password, hash))
  }

  private passwordTask<T>(action: () => Promise<T>) {
    const work = this.passwordWork.then(action)
    this.passwordWork = work.catch(() => {})
    return work
  }

  async report(month?: string): Promise<Dashboard> {
    const day = today()
    if (month) return calculate(this.env.DB, day, month)
    if (this.refresh) return this.refresh
    this.refresh = this.regenerate(day)
    try { return await this.refresh } finally { this.refresh = undefined }
  }

  async reportAt(day:string): Promise<Dashboard> {
    const selected=date(day)
    if(selected===today()) return this.report()
    return calculate(this.env.DB,selected)
  }

  dashboard(period: PeriodKey, flowPeriod: PeriodKey, accountId?: string) {
    return calculate(this.env.DB, today(), undefined, period, flowPeriod, accountId)
  }

  async writeFamilyExport(id: string, createdAt: string) {
    const report = await this.report()
    await writeFamilyExport(this.env, id, createdAt, Object.fromEntries(report.accounts.map((account) => [account.id, account.balance])))
  }

  private async regenerate(day: string) {
    const db = this.env.DB
    const current = await first<{ revision: number; data: string | null; version: number }>(db, `SELECT l.revision,
      s.data, s.revision AS version FROM ledger_revision l LEFT JOIN snapshots s ON s.id = ? WHERE l.id = 1`, day)
    if (current?.data && current.revision === current.version) return JSON.parse(current.data) as Dashboard
    const data = await calculate(db, day)
    await sql(db, `INSERT INTO snapshots(id,revision,data) VALUES (?,?,?)
      ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data
      WHERE excluded.revision >= snapshots.revision`, day, current?.revision ?? 0, JSON.stringify(data)).run()
    return data
  }
}
