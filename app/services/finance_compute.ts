import { DurableObject } from 'cloudflare:workers'
import { date, familyCurrency, familyToday, first, rows, sql, today } from '../models/application_record'
import { allAccounts, getAccount, type Account, type Entry } from '../models/ledger'
import { resolveOpeningBalance } from '../models/account/opening_balance_manager'
import { publishedAccounts, type AccountWithFirstEntry } from '../models/account/history'
import { forwardHoldings, type HoldingPrice } from '../models/holding/forward_calculator'
import { Money } from '../../lib/money'
import { latestOnOrBefore, monthlyObservationDates, periodDays, periodStart, shiftDate, type PeriodKey } from '../models/period'
import { hashPassword, verifyPassword } from '../models/user/password.mjs'
import { writeFamilyExport, type FamilyExportJob } from '../jobs/family_data_export_job'
import type { Bindings } from '../../config/worker_types'

type Rate = { from_currency: string; to_currency: string; date: string; rate: string }
type RateHistory = Map<string, Rate[]>
type Price = { price: string | null; date: string | null; security_id: string; ticker: string; name: string; currency: string }
export type AccountChartView = 'balance'|'cash_balance'|'holdings_balance'
type GroupChart = { currency: string; favorableDirection: 'up' | 'down' }
type LedgerRange = { latest_entry: string | null; first_trade: string | null }
type BalanceSample = { balance: string; cash: string; holdings_value: string }
type CalculatedAccountBalance = AccountBalance & BalanceSample
export type ChartPoint = { date: string; value: string; previous: string }
export type AccountBalance = Account & {
  balance: string
  cash: string
  converted: string | null
  pricesMissing: string[]
  holdings: { id: string; ticker: string; name: string; quantity: string; price: string | null; currency: string; value: string | null }[]
}
export type Dashboard = {
  currency: string; assets: string; liabilities: string; net: string; income: string; expenses: string
  missing: string[]; accounts: AccountBalance[]; trends: ChartPoint[]
  spent: Record<string, string>
  earned: Record<string, string>
  history?: BalanceHistoryPoint[]
  accountHistories?: Record<string,AccountMonthlyHistory>
}
type AccountMonthlyHistory = {startDate:string;historyStart:string;values:string[]}
export type BalanceHistoryPoint = {
  date: string
  assets: string
  liabilities: string
  net: string
  accounts: { id: string; balance: string; cash:string; converted: string | null; classification: 'asset' | 'liability'; active: number;
    holdings_value: string }[]
}
export type AccountActivityBalance = {
  start_balance:string;start_cash_balance:string;start_non_cash_balance:string
  cash_inflows:string;cash_outflows:string;non_cash_inflows:string;non_cash_outflows:string
  cash_adjustments:string;non_cash_adjustments:string;net_market_flows:string
  end_balance:string;end_cash_balance:string;end_non_cash_balance:string
}
const snapshotVersion = 2
const zero = () => new Money(0)
type Decimal = ReturnType<typeof zero>

function rateHistory(rates:Rate[]):RateHistory {
  const history:RateHistory=new Map()
  for(const rate of rates) {
    const key=`${rate.from_currency}:${rate.to_currency}`
    const series=history.get(key)??[]
    series.push(rate)
    history.set(key,series)
  }
  for(const series of history.values()) series.sort((a,b)=>a.date.localeCompare(b.date))
  return history
}

function exchangeExact(rates: RateHistory, amount: Decimal, from: string, to: string, day: string) {
  if (from === to || amount.isZero()) return amount
  const rate=latestOnOrBefore(rates.get(`${from}:${to}`),day)
  return rate?.date===day ? amount.times(rate.rate) : amount
}

function exchangeAtOrBefore(rates:RateHistory,amount:Decimal,from:string,to:string,day:string) {
  if(from===to||amount.isZero()) return amount
  const rate=latestOnOrBefore(rates.get(`${from}:${to}`),day)
  return rate ? amount.times(rate.rate) : amount
}

function ledgerAmount(amount:Decimal) {
  return amount.toDecimalPlaces(4).toFixed()
}

type LedgerScope = 'visible'|'published'|'archive'
type BalanceEntry = Pick<Entry,'id'|'account_id'|'date'|'kind'|'valuation_type'|'amount'|'created_at'|'currency'|
  'excluded'|'category_id'|'transaction_kind'|'security_id'|'quantity'|'price'|'trade_currency'>

async function allLedger(db:D1Database,end:string|null,scope:LedgerScope) {
  const entries: BalanceEntry[] = []
  let cursor = ''
  const sources = {visible:'ledger',published:'entries',archive:'export_entries'}
  const query = `SELECT e.id,e.account_id,e.date,e.kind,e.valuation_type,e.amount,e.created_at,e.currency,
    e.excluded,e.category_id,e.transaction_kind,e.security_id,e.quantity,e.price,e.trade_currency
    FROM ${sources[scope]} e JOIN accounts a ON a.id=e.account_id
    ${scope==='published'?'LEFT JOIN imports i ON i.id=e.import_id':''}
    WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND e.id>?
      ${scope==='published'?"AND (e.import_id IS NULL OR i.status='complete' OR (i.status='failed' AND i.failure_kind='revert'))":''}
      AND (? IS NULL OR e.date<=? OR e.valuation_type='opening_anchor') ORDER BY e.id LIMIT 1500`
  for (;;) {
    const chunk = await rows<BalanceEntry>(db,query,cursor,end,end)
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

function balanceKind(account: Account) {
  if (account.type === 'investment' || account.type === 'crypto') return 'investment'
  if (account.type === 'depository' || account.type === 'credit_card') return 'cash'
  return 'non_cash'
}

const ledgerRangeColumns = `MAX(date) AS latest_entry,
  MIN(CASE WHEN kind='trade' AND price IS NOT NULL THEN date END) AS first_trade`

function lastBalanceDate(account: Account, range: LedgerRange | null | undefined, today: string) {
  const lastEntry = range?.latest_entry ?? today
  if (balanceKind(account) === 'investment' && range?.first_trade && range.first_trade <= today && today > lastEntry)
    return today
  return lastEntry
}

function startingBalances(account: Account, opening: ReturnType<typeof resolveOpeningBalance>, day: string,
  current: BalanceSample, previous?: BalanceSample) {
  const kind = balanceKind(account)
  if (day === opening.date) {
    const total = new Money(opening.amount)
    const nonCash = kind === 'non_cash' ? total : kind === 'investment' ? new Money(current.holdings_value) : zero()
    return { cash: total.minus(nonCash), nonCash }
  }
  const cash = new Money(previous?.cash ?? 0)
  // Investment balances carry forward raw holdings, even after the generated opening-day value differed.
  const nonCash = kind === 'investment' ? new Money(previous?.holdings_value ?? 0) : new Money(previous?.balance ?? 0).minus(cash)
  return { cash, nonCash }
}

type ReportOptions = {
  month?: string; period?: PeriodKey; flowPeriod?: PeriodKey; accountId?: string | string[]; historyDays?: string[]
  includeTrends?: boolean; includeFamilyHistory?: boolean; accountHistory?:boolean; includePendingAccounts?:boolean
  includeSettledAccountTrends?: boolean
  chartView?: AccountChartView; groupChart?: GroupChart; holdingSyncDay?: string; latestBalances?:boolean
}

async function calculate(db: D1Database, day: string, {
  month, period = 'last_30_days', flowPeriod, accountId, historyDays, includeTrends = true, includeFamilyHistory = false, accountHistory=false,
  includePendingAccounts=false, includeSettledAccountTrends=false,
  chartView = 'balance', groupChart, holdingSyncDay = day, latestBalances=false,
}: ReportOptions = {}): Promise<Dashboard> {
  const end = month ? dateBefore(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)).toISOString().slice(0, 10), 1) : day
  const dataEnd = [end, ...(historyDays ?? [])].reduce((latest, date) => date > latest ? date : latest, end)
  const balanceDay = end > day ? day : end
  const start = flowPeriod ? periodStart(day, flowPeriod) : (month ?? day.slice(0, 7)) + '-01'
  // Rails' net worth builder uses daily sampling. Account charts use the period's interval.
  const trendDays = month || !includeTrends ? [] : periodDays(day, period, accountId === undefined ? 1 : undefined)
  const published = accountHistory || includePendingAccounts
  const accountQuery:Promise<AccountWithFirstEntry[]> = published?publishedAccounts(db,{withFirstEntry:accountHistory,caseSensitive:includePendingAccounts}):
    includeFamilyHistory?rows<Account>(db,`SELECT * FROM export_accounts
      WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY name COLLATE NOCASE,id`):allAccounts(db)
  const [accounts, entries, rates, prices, ranges, currency, disabledAccounts] = await Promise.all([
    accountQuery,
    allLedger(db,latestBalances?null:dataEnd,published?'published':includeFamilyHistory?'archive':'visible'),
    latestBalances?rows<Rate>(db,'SELECT * FROM market_rates'):
      rows<Rate>(db,'SELECT * FROM market_rates WHERE date <= ? OR date = ?',dataEnd,holdingSyncDay),
    rows<Price>(db, `SELECT p.security_id,p.date,p.price,s.ticker,s.name,p.currency FROM market_prices p
      JOIN securities s ON s.id=p.security_id WHERE p.date<=? AND p.quote_rank=1
      UNION ALL SELECT id, NULL, NULL, ticker, name, currency FROM securities ORDER BY date`, dataEnd),
    trendDays.length ? rows<LedgerRange & { account_id: string }>(db, `SELECT account_id,${ledgerRangeColumns}
      FROM ledger GROUP BY account_id`) : [],
    familyCurrency(db),
    includeSettledAccountTrends ? rows<Account>(db,`SELECT * FROM visible_accounts WHERE status='disabled'
      AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`) : [],
  ])
  const selectedAccountIds=accountId===undefined?undefined:Array.isArray(accountId)?accountId:[accountId]
  if(selectedAccountIds?.length) {
    const missing=selectedAccountIds.filter((id)=>!accounts.some((account)=>account.id===id))
    const additional=await Promise.all(missing.map(async(id)=>{try{return await getAccount(db,id)}catch{return undefined}}))
    accounts.push(...additional.filter((account):account is Account=>account!==undefined))
  }
  const ratesByKey = rateHistory(rates)
  const securities = new Map(prices.map((price) => [price.security_id, { ticker: price.ticker, name:price.name, currency: price.currency }]))
  const pricesBySecurity = new Map<string, HoldingPrice[]>()
  for (const price of prices) {
    if (!price.date || price.price === null) continue
    const history = pricesBySecurity.get(price.security_id)
    const datedPrice = { date:price.date, price:price.price, currency:price.currency }
    if (history) history.push(datedPrice)
    else pricesBySecurity.set(price.security_id, [datedPrice])
  }
  const byAccount = new Map<string, BalanceEntry[]>()
  for (const entry of entries) {
    const existing = byAccount.get(entry.account_id)
    if (existing) existing.push(entry)
    else byAccount.set(entry.account_id, [entry])
  }
  const sortedByAccount = new Map([...byAccount].map(([id, list]) => [id, list.sort((a, b) =>
    a.date.localeCompare(b.date) || Number(a.kind === 'valuation') - Number(b.kind === 'valuation') ||
    a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))]))
  const balanceAccounts = [...accounts, ...disabledAccounts]
  const openings = new Map(balanceAccounts.map((account) => [account.id, resolveOpeningBalance(sortedByAccount.get(account.id) ?? [], day)]))
  const holdingsByAccount = new Map(balanceAccounts.map((account) => [account.id,
    forwardHoldings(sortedByAccount.get(account.id) ?? [], pricesBySecurity, holdingSyncDay,
      (price, from) => exchangeExact(ratesByKey, price, from, account.currency, holdingSyncDay))]))

  function balanceSeries(account: Account, dates: string[], includeHoldings = true): CalculatedAccountBalance[] {
    let total = zero()
    let opened = false
    const kind = balanceKind(account)
    const opening = openings.get(account.id)!
    const missing = new Set<string>()
    const activeEntries = sortedByAccount.get(account.id) ?? []
    const holdingsOn = holdingsByAccount.get(account.id)!
    let entryIndex = 0
    let activeDay:string|undefined
    let holdingsBeforeOpening: Decimal | undefined

    function openAccount(asOf: string) {
      // Rails seeds opening-day non-cash from that day's holdings. Its generated
      // closing balance also applies the movement from the preceding day's holdings.
      if (kind === 'investment' && asOf === opening.date) {
        const previousDay = dateBefore(opening.date, 1)
        holdingsBeforeOpening = zero()
        for (const { amount } of holdingsOn(previousDay)) {
          if (amount) holdingsBeforeOpening = holdingsBeforeOpening.plus(amount)
        }
      }
      total = new Money(opening.amount)
      opened = true
    }

    function apply(entry: BalanceEntry) {
      if (entry.date < opening.date) return
      const converted = exchangeExact(ratesByKey, new Money(entry.amount), entry.currency, account.currency, entry.date)
      if (entry.kind === 'valuation') {
        total = converted
        missing.clear()
        if (kind !== 'investment') return
        for (const { id, amount } of holdingsOn(entry.date)) {
          if (amount) total = total.minus(amount)
          else missing.add(securities.get(id)?.ticker ?? id)
        }
        return
      }
      if (kind === 'non_cash' && account.type !== 'loan') return
      total = account.classification === 'liability' ? total.plus(converted) : total.minus(converted)
    }

    return dates.map((asOf) => {
      while (entryIndex < activeEntries.length && activeEntries[entryIndex].date <= asOf) {
        const entry = activeEntries[entryIndex++]
        if(activeDay&&activeDay!==entry.date) {
          // Rails persists each day's closing balance at four decimal places.
          total=new Money(ledgerAmount(total))
        }
        activeDay=entry.date
        if (!opened && entry.date >= opening.date) openAccount(asOf)
        apply(entry)
      }
      if (!opened && opening.date <= asOf) openAccount(asOf)

      let holdingsValue = zero()
      const holdings: AccountBalance['holdings'] = []
      for (const { id, quantity, price, amount } of holdingsOn(asOf)) {
        const security = securities.get(id)
        if (!security) continue
        if (includeHoldings) holdings.push({ id, ticker: security.ticker, name:security.name, quantity: quantity.toFixed(),
          price: price?.toFixed() ?? null, value: amount?.toFixed() ?? null, currency: account.currency })
        if (amount) holdingsValue = holdingsValue.plus(amount)
        else missing.add(security.ticker)
      }
      let value = kind === 'investment' && opened ? total.plus(holdingsValue) : total
      if (asOf === opening.date && holdingsBeforeOpening !== undefined) {
        value = value.plus(holdingsValue.minus(holdingsBeforeOpening))
      }
      const roundedBalance=new Money(ledgerAmount(value))
      const roundedCash=new Money(ledgerAmount(total))
      const householdValue = exchangeExact(ratesByKey, roundedBalance, account.currency, currency, asOf)
      return { ...account, opening_date: opening.date, opening_balance: opening.amount,
        balance: roundedBalance.toFixed(), cash: kind === 'non_cash' ? '0' : roundedCash.toFixed(),
        converted: householdValue.toFixed(), pricesMissing: [...missing], holdings, holdings_value: ledgerAmount(holdingsValue) }
    })
  }

  function balance(account: Account, asOf: string): AccountBalance {
    return balanceSeries(account, [asOf])[0]
  }

  let assets = zero()
  let liabilities = zero()
  let income = zero()
  let expenses = zero()
  const spent: Record<string, string> = {}
  const earned: Record<string, string> = {}
  const missing = new Set<string>()
  const historyBalances = historyDays?.length
    ? new Map(accounts.map((account) => [account.id, balanceSeries(account, historyDays)]))
    : undefined
  const currentHistoryIndex = historyDays?.findIndex((date) => date === balanceDay) ?? -1
  const balances = accounts.map((account)=>{
    const latestDate = latestBalances ? sortedByAccount.get(account.id)?.at(-1)?.date : undefined
    if (latestDate && latestDate>balanceDay) {
      // Rails uses the last closing balance and the current day's FX and holdings.
      const [current,latest] = balanceSeries(account,[balanceDay,latestDate])
      return {...latest,holdings:current.holdings,pricesMissing:current.pricesMissing,
        converted:exchangeExact(ratesByKey,new Money(latest.balance),account.currency,currency,balanceDay).toFixed()}
    }
    return currentHistoryIndex>=0 ? historyBalances!.get(account.id)![currentHistoryIndex] : balance(account,balanceDay)
  })
  const visibleBalances=balances.filter((account)=>account.status==='active'||account.status==='draft')
  const activeIds = new Set(visibleBalances.map((account) => account.id))
  for (const account of visibleBalances) {
    if (account.classification === 'asset') assets = assets.plus(account.converted ?? 0)
    else liabilities = liabilities.plus(account.converted ?? 0)
    for (const reason of account.pricesMissing) missing.add(`${account.name}: ${reason}`)
  }
  for (const entry of entries) {
    if (!['transaction','transfer'].includes(entry.kind) || ['funds_movement','cc_payment','one_time'].includes(entry.transaction_kind) ||
      entry.excluded || entry.date < start || entry.date > end || !activeIds.has(entry.account_id))
      continue
    const converted = exchangeExact(ratesByKey, new Money(entry.amount), entry.currency, currency, entry.date)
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
  const chartAccounts = selectedAccountIds ? accounts.filter((a) => selectedAccountIds.includes(a.id))
    : [...visibleBalances, ...disabledAccounts]
  const rangeByAccount = new Map(ranges.map((range) => [range.account_id, range]))
  const trendTotals = trendDays.map(zero)
  const trendStartingTotals = trendDays.map(zero)
  if (trendDays.length) {
    const chartCurrency = groupChart?.currency ?? (selectedAccountIds ? undefined : currency)
    const positiveClass = groupChart?.favorableDirection === 'down' ? 'liability' : 'asset'
    for (const account of chartAccounts) {
      const opening = openings.get(account.id)!
      const lastObservation = lastBalanceDate(account, rangeByAccount.get(account.id), day)
      const observationDays = trendDays.map((date) => date > lastObservation ? lastObservation : date)
      const observed = new Map(observationDays.filter((date) => date >= opening.date)
        .map((date) => [date, dateBefore(date, 1)]))
      const neededDays = [...new Set([...observed.keys(), ...observed.values()])].sort()
      const snapshots = new Map(balanceSeries(account, neededDays, false).map((balance, index) => [neededDays[index], balance]))
      const disabled = account.status === 'disabled' && !selectedAccountIds
      // Retain settled balances in history while honoring exclusion of disabled accounts still holding a balance.
      if (disabled && !new Money(snapshots.get(observationDays.at(-1)!)?.balance ?? 0).isZero()) continue
      observationDays.forEach((observedDay, index) => {
        if (observedDay < opening.date) return
        if (disabled && trendDays[index] > lastObservation) return
        const snapshot = snapshots.get(observedDay)!
        const start = startingBalances(account, opening, observedDay, snapshot, snapshots.get(observed.get(observedDay)!))
        let value = new Money(snapshot.balance)
        let previous = start.cash.plus(start.nonCash)
        if (chartView === 'cash_balance') {
          value = new Money(snapshot.cash)
          previous = start.cash
        } else if (chartView === 'holdings_balance') {
          value = account.classification === 'asset' ? value.minus(snapshot.cash) : zero()
          previous = account.classification === 'asset' ? start.nonCash : zero()
        }
        if (chartCurrency) {
          value = exchangeAtOrBefore(ratesByKey, value, account.currency, chartCurrency, trendDays[index])
          previous = exchangeAtOrBefore(ratesByKey, previous, account.currency, chartCurrency, trendDays[index])
          if (account.classification !== positiveClass) {
            value = value.negated()
            previous = previous.negated()
          }
        }
        trendTotals[index] = trendTotals[index].plus(value)
        trendStartingTotals[index] = trendStartingTotals[index].plus(previous)
      })
    }
  }
  const trends = trendDays.map((date, index) => ({ date, value: trendTotals[index].toFixed(), previous: trendStartingTotals[index].toFixed() }))
  const history = historyDays && historyBalances ? historyDays.map((date, index) => {
    let historicalAssets = zero()
    let historicalLiabilities = zero()
    const historicalAccounts = accounts.map((account) => {
      const point = historyBalances.get(account.id)![index]
      const converted=exchangeAtOrBefore(ratesByKey,new Money(point.balance),account.currency,currency,date)
      if(account.status==='active'||account.status==='draft') {
        if (point.classification === 'asset') historicalAssets = historicalAssets.plus(converted)
        else historicalLiabilities = historicalLiabilities.plus(converted)
      }
      return { id: point.id, balance: point.balance, cash:point.cash, converted: converted.toFixed(), classification: point.classification,
        active: point.active, holdings_value: point.holdings_value }
    })
    return { date, assets: historicalAssets.toFixed(), liabilities: historicalLiabilities.toFixed(),
      net: historicalAssets.minus(historicalLiabilities).toFixed(), accounts: historicalAccounts }
  }) : undefined
  const oldestHistoryDate = periodStart(day,'last_5_years')
  const accountHistories = accountHistory ? Object.fromEntries(accounts.map((account)=>{
    const startDate = shiftDate(account.first_entry_date??day,-1)
    const historyStart = startDate>day?day:startDate>oldestHistoryDate?startDate:oldestHistoryDate
    const dates = startDate>day?[]:monthlyObservationDates(historyStart,day)
    const values = balanceSeries(account,dates,false).map(({balance})=>balance)
    return [account.id,{startDate,historyStart,values}]
  })) :undefined
  return { currency, assets: assets.toFixed(), liabilities: liabilities.toFixed(), net: assets.minus(liabilities).toFixed(),
    income: income.toFixed(), expenses: expenses.toFixed(), missing: [...missing].slice(0, 100), accounts: balances, trends, spent, earned,
    ...(history ? { history } : {}),...(accountHistories?{accountHistories}:{}) }
}

export class FinanceCompute extends DurableObject<Bindings> {
  private passwordWork: Promise<unknown> = Promise.resolve()
  private refresh?: {revision:number;day:string;report:Promise<Dashboard>}
  private publishedLedgerRevision = -1

  async fetch(request: Request) {
    const session = request.headers.get('X-IFinance-Session')
    if (new URL(request.url).pathname!=='/ledger_updates' || request.headers.get('Upgrade')!=='websocket' || !session)
      return new Response(null,{status:404})
    const [client,server] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(server,[session])
    const revision = await this.ledgerRevision()
    server.send(String(revision))
    return new Response(null,{status:101,webSocket:client})
  }

  async publishLedgerRevision() {
    if (!this.ctx.getWebSockets().length) return
    const revision = await this.ledgerRevision()
    if (revision<=this.publishedLedgerRevision) return

    const sockets = this.ctx.getWebSockets().map((socket)=>({socket,session:this.ctx.getTags(socket)[0]}))
    const sessions = await rows<{digest:string}>(this.env.DB,`SELECT s.digest FROM sessions s JOIN users u ON u.id=s.user_id
      JOIN family_preferences f ON f.id=1 AND f.family_id=u.family_id
      WHERE s.expires_at>? AND u.active=1 AND s.digest IN (SELECT value FROM json_each(?))`,
      Math.floor(Date.now()/1000),JSON.stringify([...new Set(sockets.map(({session})=>session))]))
    if (revision<=this.publishedLedgerRevision) return
    this.publishedLedgerRevision = revision
    const active = new Set(sessions.map(({digest})=>digest))

    for (const {socket,session} of sockets) {
      if (socket.readyState!==WebSocket.OPEN) continue
      try {
        if (active.has(session)) socket.send(String(revision))
        else socket.close(4001,'Session ended')
      } catch { /* A client may disconnect during a broadcast. */ }
    }
  }

  webSocketMessage(socket:WebSocket) {
    socket.close(1008,'Read-only connection')
  }

  webSocketClose(socket:WebSocket) {
    if (socket.readyState!==WebSocket.CLOSED) socket.close()
  }

  private async ledgerRevision() {
    return (await first<{revision:number}>(this.env.DB,'SELECT revision FROM ledger_revision WHERE id=1'))?.revision ?? 0
  }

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
    const current = await first<{revision:number;timezone:string|null}>(this.env.DB,`SELECT l.revision,f.timezone FROM ledger_revision l
      LEFT JOIN family_preferences f ON f.id=1 WHERE l.id=1`)
    const day = today(current?.timezone??undefined)
    if (month) return calculate(this.env.DB, day, { month })
    const revision = current?.revision??0
    if (this.refresh?.day===day && this.refresh.revision===revision) return this.refresh.report
    const refresh = {revision,day,report:this.regenerate(day,revision)}
    this.refresh = refresh
    try { return await refresh.report } finally { if (this.refresh===refresh) this.refresh = undefined }
  }

  async reportAt(day:string): Promise<Dashboard> {
    const selected=date(day)
    const holdingSyncDay = await familyToday(this.env.DB)
    return calculate(this.env.DB, selected, { holdingSyncDay })
  }

  async accountsById(ids:string[],includePendingAccounts=false) {
    const selected=[...new Set(ids)]
    if(!selected.length) return []
    const report = await calculate(this.env.DB,await familyToday(this.env.DB),{accountId:selected,includeTrends:false,latestBalances:true,includePendingAccounts})
    return report.accounts.filter((account)=>selected.includes(account.id))
  }

  async manualAccounts() {
    const day = await familyToday(this.env.DB)
    const {accounts} = await calculate(this.env.DB,day,{includePendingAccounts:true,includeTrends:false,latestBalances:true})
    return accounts
  }

  async accountActivityBalances(accountId:string,days:string[]):Promise<Record<string,AccountActivityBalance|null>> {
    const selected=[...new Set(days.map((day)=>date(day)))].sort()
    if(!selected.length) return {}
    const account=await first<Account>(this.env.DB,`SELECT a.* FROM accounts a LEFT JOIN imports i ON i.id=a.import_id
      WHERE a.id=? AND a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
        AND (a.import_id IS NULL OR i.status='complete' OR (i.status='failed' AND i.failure_kind='revert') OR a.deletion_status='pending_deletion')`,accountId)
    if(!account) return Object.fromEntries(selected.map((day)=>[day,null]))
    const pendingDeletion=account.deletion_status==='pending_deletion'
    const entryFrom=pendingDeletion?'entries e LEFT JOIN imports i ON i.id=e.import_id':'ledger e'
    const importFilter=pendingDeletion?" AND (e.import_id IS NULL OR i.status='complete' OR (i.status='failed' AND i.failure_kind='revert'))":''
    const rangeColumns=pendingDeletion
      ? 'MAX(e.date) AS latest_entry,MIN(CASE WHEN e.kind=\'trade\' AND e.price IS NOT NULL THEN e.date END) AS first_trade'
      : ledgerRangeColumns
    const balanceDates=[...new Set(selected.flatMap((day)=>[dateBefore(day,1),day]))].sort()
    const today = await familyToday(this.env.DB)
    const [report,activityEntries,ledgerRange]=await Promise.all([
      calculate(this.env.DB, today, { accountId, historyDays:balanceDates, includeTrends:false,includePendingAccounts:pendingDeletion }),
      rows<{date:string;kind:'transaction'|'transfer'|'trade';amount:string;rate:string|null}>(this.env.DB,`SELECT e.date,e.kind,e.amount,r.rate
        FROM ${entryFrom} LEFT JOIN market_rates r ON r.date=e.date AND r.from_currency=e.currency AND r.to_currency=?
        WHERE e.account_id=? AND e.date IN (SELECT value FROM json_each(?))${importFilter}
          AND e.kind IN ('transaction','transfer','trade') ORDER BY e.date,e.created_at,e.id`,
        account.currency,accountId,JSON.stringify(selected)),
      first<LedgerRange>(this.env.DB, `SELECT ${rangeColumns} FROM ${entryFrom} WHERE e.account_id=?${importFilter}`, accountId),
    ])
    const computedAccount = report.accounts.find((row) => row.id === accountId)
    if (!computedAccount) return Object.fromEntries(selected.map((day) => [day, null]))
    const opening = { date: computedAccount.opening_date, amount: computedAccount.opening_balance }
    const points=new Map((report.history??[]).map((point)=>[
      point.date,point.accounts.find((row)=>row.id===accountId),
    ]))
    const entriesByDate=new Map<string,typeof activityEntries>()
    for(const entry of activityEntries) {
      const list=entriesByDate.get(entry.date)??[]
      list.push(entry);entriesByDate.set(entry.date,list)
    }
    const zero=()=>new Money(0)
    const fixed=(value:Decimal)=>ledgerAmount(value)
    const result:Record<string,AccountActivityBalance|null>={}
    const kind = balanceKind(account)
    const nonCash = kind === 'non_cash'
    const investment = kind === 'investment'
    const latestBalanceDate = lastBalanceDate(account, ledgerRange, today)
    const flowsFactor=account.classification==='asset'?1:-1
    for(const day of selected) {
      if(day<opening.date || day>latestBalanceDate) { result[day]=null;continue }
      const current=points.get(day)
      if(!current) { result[day]=null;continue }
      const previous=points.get(dateBefore(day,1))
      const endBalance=new Money(current.balance),endCash=new Money(current.cash)
      const endNonCash=endBalance.minus(endCash)
      const { cash: startCash, nonCash: startNonCash } = startingBalances(account, opening, day, current, previous)
      let transactionInflows=zero(),transactionOutflows=zero()
      let tradeInflows=zero(),tradeOutflows=zero()
      for(const entry of entriesByDate.get(day)??[]) {
        const amount=new Money(entry.amount).times(entry.rate??1)
        if(entry.kind==='trade') {
          if(amount.isNegative()) tradeInflows=tradeInflows.plus(amount)
          else tradeOutflows=tradeOutflows.plus(amount)
        } else if(amount.isNegative()) transactionInflows=transactionInflows.plus(amount)
        else transactionOutflows=transactionOutflows.plus(amount)
      }
      let cashInflows=zero(),cashOutflows=zero(),nonCashInflows=zero(),nonCashOutflows=zero()
      if(nonCash&&account.type==='loan') {
        nonCashInflows=transactionInflows.abs();nonCashOutflows=transactionOutflows
      } else if(!nonCash) {
        cashInflows=transactionInflows.abs().plus(tradeInflows.abs())
        cashOutflows=transactionOutflows.plus(tradeOutflows)
        nonCashOutflows=tradeInflows.abs();nonCashInflows=tradeOutflows
      }
      const netCashFlow=cashInflows.minus(cashOutflows)
      const netNonCashFlow=nonCashInflows.minus(nonCashOutflows)
      const netMarketFlows = investment
        ? new Money(current.holdings_value).minus(previous?.holdings_value ?? 0).minus(netNonCashFlow)
        : zero()
      const cashAdjustments=nonCash?zero():endCash.minus(startCash).minus(netCashFlow.times(flowsFactor))
      const nonCashAdjustments=nonCash?endNonCash.minus(startNonCash).minus(netNonCashFlow.times(flowsFactor)):zero()
      result[day]={
        start_balance:fixed(startCash.plus(startNonCash)),start_cash_balance:fixed(startCash),start_non_cash_balance:fixed(startNonCash),
        cash_inflows:fixed(cashInflows),cash_outflows:fixed(cashOutflows),non_cash_inflows:fixed(nonCashInflows),non_cash_outflows:fixed(nonCashOutflows),
        cash_adjustments:fixed(cashAdjustments),non_cash_adjustments:fixed(nonCashAdjustments),net_market_flows:fixed(netMarketFlows),
        end_balance:fixed(endBalance),end_cash_balance:fixed(endCash),end_non_cash_balance:fixed(endNonCash),
      }
    }
    return result
  }

  async reportWithHistory(startDate:string,asOfDate?:string):Promise<Dashboard> {
    const holdingSyncDay = await familyToday(this.env.DB)
    const day = asOfDate?date(asOfDate):holdingSyncDay
    return calculate(this.env.DB,day,{historyDays:monthlyObservationDates(date(startDate),day),includeTrends:false,
      holdingSyncDay,latestBalances:day===holdingSyncDay})
  }

  async accountMonthlyHistories() {
    const asOfDate = await familyToday(this.env.DB)
    const {accounts,accountHistories} = await calculate(this.env.DB,asOfDate,{accountHistory:true,includeTrends:false,latestBalances:true})
    return {asOfDate,accounts,histories:accountHistories!}
  }

  async dashboard(period: PeriodKey, flowPeriod: PeriodKey, accountId?: string, chartView:AccountChartView='balance',includePendingAccounts=false) {
    return calculate(this.env.DB,await familyToday(this.env.DB),{period,flowPeriod,accountId,chartView,latestBalances:true,
      includePendingAccounts,includeSettledAccountTrends:accountId===undefined})
  }

  async accountGroupTrend(ids: string[], chart: GroupChart) {
    if (!ids.length) return []
    const report = await calculate(this.env.DB, await familyToday(this.env.DB), { accountId:ids, groupChart:chart })
    return report.trends
  }

  async writeFamilyExport(job:FamilyExportJob) {
    const db = this.env.DB
    const revision = await this.ledgerRevision()
    const report = await calculate(db,await familyToday(db),{includeTrends:false,includeFamilyHistory:true,latestBalances:true})
    await writeFamilyExport(this.env,job,revision,Object.fromEntries(report.accounts.map((account) =>
      [account.id, { balance:account.balance,cash:account.cash }])))
  }

  private async regenerate(day: string, revision:number) {
    const db = this.env.DB
    const current = await first<{ data: string; currency: string }>(db, `SELECT s.data,f.currency FROM snapshots s
      JOIN family_preferences f ON f.id=1 WHERE s.id=? AND s.revision=?`,day,revision)
    if (current) {
      const cached = JSON.parse(current.data) as { version?: number; report?: Dashboard }
      if (cached.version === snapshotVersion && cached.report?.currency === current.currency) return cached.report
    }
    const data = await calculate(db,day,{latestBalances:true})
    await sql(db, `INSERT INTO snapshots(id,revision,data) SELECT ?,?,? WHERE EXISTS(SELECT 1 FROM family_preferences WHERE id=1)
      AND (SELECT revision FROM ledger_revision WHERE id=1)=?
      ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,data=excluded.data
      WHERE excluded.revision >= snapshots.revision`,day,revision,JSON.stringify({version:snapshotVersion,report:data}),revision).run()
    return data
  }
}
