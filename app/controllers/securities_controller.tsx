import { Hono } from 'hono'
import { familyToday, InputError, rows, touchLedger } from '../models/application_record'
import { form, redirect, render, returnPath, type AppContext } from './application_controller'
import { getSecurity, rateStatement, saveSecurity, type Entry, type Security } from '../models/ledger'
import { currentSecurityPrice, priceStatement, searchLocalSecurities } from '../models/security'
import { currencyOptions, formatMoney } from '../../lib/money'
import type { Environment } from '../../config/worker_types'
import { Buttonish } from '../components/DS/buttonish'
import { displayDate, Empty, Field, flowMoney, Heading, Notice, Panel, Select } from '../views/layouts/application'

export const securityRoutes = new Hono<Environment>()

securityRoutes.get('/securities', async (c) => {
  const query=(c.req.query('q') ?? '').trim().slice(0,80)
  const securities=await searchLocalSecurities(c.env.DB,query)
  if(c.req.header('accept')?.includes('application/json')) return c.json({securities})
  return render(c,'Securities',<>
    <Heading title="Local securities"><span class="text-sm text-secondary">Search securities recorded in this household.</span></Heading>
    <Panel><form method="get" action="/securities" class="mb-4 flex gap-2">
      <Field name="q" label="Ticker, name, or exchange" value={query} /><button class="button-secondary self-end">Search</button>
    </form>
    {securities.length ? <ul class="divide-y divide-gray-200">{securities.map((security)=><li class="flex justify-between gap-3 py-3 text-sm">
      <a class="link" href={`/securities/${security.id}`}>{security.ticker} · {security.name}</a><span class="text-secondary">{security.exchange || 'Manual'} · {security.currency}</span>
    </li>)}</ul> : <p class="text-sm text-secondary">No matching local securities. Add a ticker from Investments.</p>}</Panel>
  </>)
})

type PriceDraft = {securityId?:string;returnTo?:string;date?:string;price?:string;currency?:string;error:string}

async function marketData(c:AppContext,draft?:PriceDraft) {
  const db = c.env.DB
  const todayDate = await familyToday(db)
  const selectedSecurityId = draft?.securityId??c.req.query('security_id')
  const returnTo = draft?.returnTo??returnPath(c.req.query('return_to'))
  const [report, securities, rates, markets, trades] = await Promise.all([
    c.env.COMPUTE.getByName('report').report(),
    rows<Security>(db, 'SELECT * FROM securities ORDER BY ticker'),
    rows<{ date: string; from_currency: string; to_currency: string; rate: string }>(db, 'SELECT * FROM market_rates ORDER BY date DESC LIMIT 20'),
    rows<{ ticker: string; date: string; price: string; currency: string }>(db, `SELECT s.ticker,p.date,p.price,p.currency FROM market_prices p
      JOIN securities s ON s.id=p.security_id ${selectedSecurityId?'WHERE p.security_id=?':''}
      ORDER BY p.date DESC,s.ticker,p.quote_rank LIMIT 20`,...(selectedSecurityId?[selectedSecurityId]:[])),
    rows<Entry & { ticker: string }>(db,`SELECT e.*,s.ticker FROM ledger e JOIN securities s ON s.id=e.security_id
      JOIN visible_accounts a ON a.id=e.account_id WHERE e.kind='trade'
      AND a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
      ORDER BY e.date DESC,e.created_at DESC,e.id DESC LIMIT 25`),
  ])
  const selectedSecurity = securities.find(({id})=>id===selectedSecurityId)
  const currentQuote = selectedSecurity&&!draft?await currentSecurityPrice(db,selectedSecurity.id,todayDate):null
  const securityBoundToHolding = Boolean(selectedSecurity && returnTo)
  return render(c, 'Investments', <>
    <Heading title="Investments">
      {returnTo&&<Buttonish href={returnTo} variant="outline" icon="arrow-left">Back to holdings</Buttonish>}
      <a class="button" href="/trades/new" data-turbo-frame="modal">Add trade</a>
    </Heading>
    <Panel title="Portfolio"><div class="overflow-x-auto">
      <table class="table"><thead><tr><th>Account</th><th>Ticker</th><th>Quantity</th><th>Value</th></tr></thead>
        <tbody>{report.accounts.flatMap((a) => a.holdings.map((h) => <tr><td><a class="link" href={`/accounts/${a.id}`}>{a.name}</a></td>
          <td>{h.ticker}</td><td>{h.quantity}</td><td>{h.value ? formatMoney(h.value, h.currency,{locale:c.get('user').family_locale}) : 'Not valued'}</td></tr>))}</tbody>
      </table>
    </div>{!report.accounts.some((a) => a.holdings.length) && <Empty>No holdings yet.</Empty>}</Panel>
    <Panel title="Recent trades">
      {trades.length ? <ul class="divide-y divide-gray-200">{trades.map((trade) => <li class="flex flex-wrap justify-between gap-2 py-3 text-sm">
        <a class="link" href={`/trades/${trade.id}`} data-turbo-frame="drawer">{trade.ticker} · {trade.quantity?.startsWith('-') ? 'Sold' : 'Bought'} {trade.quantity?.replace('-', '')}</a>
        <span>{displayDate(trade.date)}</span><span>{flowMoney(trade.amount, trade.currency,c.get('user').family_locale)}</span></li>)}</ul> : <Empty>No trades yet.</Empty>}
    </Panel>
    <Panel title="Securities"><form method="post" action="/securities" class="grid gap-3 sm:grid-cols-5">
      <Field label="Ticker" name="ticker" required /><Field label="Exchange" name="exchange" /><Field label="Name" name="name" required />
      <Field label="Default quote currency" name="currency" value={report.currency} maxLength={3} required /><button class="button-secondary self-end">Add security</button>
    </form>{!!securities.length && <ul class="mt-4 flex flex-wrap gap-3">
      {securities.map((s) => <li class="rounded-lg bg-container-inset px-3 py-2 text-sm"><a class="link" href={`/securities/${s.id}`}>{s.ticker}</a> · {s.name}</li>)}</ul>}</Panel>
    <div class="grid gap-4 xl:grid-cols-2">
      <Panel id="security-prices" title="Security prices"><Notice message={draft?.error} error />
      {securities.length ? <form method="post" action="/security_prices" class="grid gap-3 sm:grid-cols-2">
        {returnTo&&<input type="hidden" name="return_to" value={returnTo} />}
        {securityBoundToHolding&&<input type="hidden" name="security_id" value={selectedSecurity?.id} />}
        <Select name={securityBoundToHolding?'selected_security':'security_id'} label="Security"
          options={securities.map((s) => ({ value: s.id, label: s.ticker + ' · ' + s.name }))}
          selected={selectedSecurity?.id} disabled={securityBoundToHolding} required />
        <Field name="date" label="Date" type="date" value={draft?.date??todayDate} required />
        <Field name="price" label="Price" inputMode="decimal" value={draft?.price??currentQuote?.price} required />
        <Select name="currency" label="Quote currency" options={currencyOptions()} placeholder="Security currency"
          selected={draft?.currency??currentQuote?.currency} />
        <div class="sm:col-span-2"><button class="button-secondary">Save price</button></div>
      </form> : <Empty>Add a security to enter prices.</Empty>}
      {!!markets.length && <ul class="mt-4 divide-y divide-gray-200">{markets.map((p) => <li class="flex justify-between gap-2 py-2 text-sm"><span>{displayDate(p.date)} · {p.ticker}</span><span>{formatMoney(p.price, p.currency,{locale:c.get('user').family_locale})}</span></li>)}</ul>}</Panel>
      <Panel title="Exchange rates"><form method="post" action="/exchange_rates" class="grid gap-3 sm:grid-cols-2">
        <Field name="from_currency" label="From currency" maxLength={3} placeholder="USD" required /><Field name="to_currency" label="To currency" value={report.currency} maxLength={3} required />
        <Field name="date" label="Date" type="date" value={todayDate} required /><Field name="rate" label="Rate" inputMode="decimal" required />
        <div><button class="button-secondary">Save rate</button></div>
      </form>
      {!!rates.length && <ul class="mt-4 divide-y divide-gray-200">{rates.map((r) => <li class="flex justify-between gap-2 py-2 text-sm"><span>{displayDate(r.date)} · {r.from_currency}/{r.to_currency}</span><span>{r.rate}</span></li>)}</ul>}</Panel>
    </div>
  </>,draft?422:200)
}

securityRoutes.get('/investments',(c)=>marketData(c))

securityRoutes.post('/securities', async (c) => { await saveSecurity(c.env.DB, await form(c)); return redirect(c, '/investments') })
securityRoutes.get('/securities/:id', async (c) => {
  const security = await getSecurity(c.env.DB, c.req.param('id'))
  return render(c, security.ticker, <><Heading title={security.ticker} /><Panel>
    <form method="post" action={c.req.path} class="grid gap-3 sm:grid-cols-2">
      <Field label="Ticker" name="ticker" value={security.ticker} required /><Field label="Exchange" name="exchange" value={security.exchange} />
      <Field label="Name" name="name" value={security.name} required /><Field label="Default quote currency" name="currency" value={security.currency} maxLength={3} required />
      <div><button class="button">Save</button></div>
    </form></Panel></>)
})
securityRoutes.post('/securities/:id', async (c) => { await saveSecurity(c.env.DB, await form(c), c.req.param('id')); return redirect(c, '/investments') })
securityRoutes.post('/security_prices', async (c) => {
  const data = await form(c)
  const returnTo = returnPath(data.return_to)
  try {
    const security = await getSecurity(c.env.DB,data.security_id)
    await c.env.DB.batch([priceStatement(c.env.DB,security,data),touchLedger(c.env.DB)])
  } catch (error) {
    if (!(error instanceof InputError) || error.status!==422 || c.req.header('Accept')?.includes('application/json')) throw error
    const field = (key:string)=>typeof data[key]==='string'?data[key]:undefined
    return marketData(c,{securityId:field('security_id'),returnTo,date:field('date'),price:field('price'),
      currency:field('currency'),error:error.message})
  }
  return redirect(c,returnTo??'/investments','Price saved')
})
securityRoutes.post('/exchange_rates', async (c) => {
  await c.env.DB.batch([rateStatement(c.env.DB, await form(c)), touchLedger(c.env.DB)])
  return redirect(c, '/investments', 'Exchange rate saved')
})

