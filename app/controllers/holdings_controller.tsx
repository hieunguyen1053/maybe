import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { first, rows } from '../models/application_record'
import { getAccount, type Entry, type Security } from '../models/ledger'
import { formatMoney, Money } from '../../lib/money'
import { form, redirect, render } from './application_controller'
import { Buttonish, Dialog } from '../components/DS/buttonish'
import { Empty, Panel } from '../views/layouts/application'
import { displayDate } from '../views/layouts/application'
import { deleteEntry } from '../models/ledger'

export const holdingRoutes = new Hono<Environment>()

type HoldingPosition = { id:string; ticker:string; name:string; quantity:string; price:string|null; value:string|null; currency:string }

holdingRoutes.get('/holdings/new',(c)=>render(c,'New holding',<Dialog title="New holding"><Empty>Coming soon...</Empty></Dialog>,200,{frame:'modal'}))

async function averageCost(db:D1Database, accountId:string, securityId:string, currency:string) {
  const buys=await rows<{price:string;currency:string;date:string}>(db, `SELECT price,currency,date FROM ledger
    WHERE account_id=? AND security_id=? AND kind='trade' AND CAST(quantity AS REAL)>0 ORDER BY date`,accountId,securityId)
  if(!buys.length) return null
  let total=new Money(0)
  for(const buy of buys) {
    const rate=buy.currency===currency ? undefined : await first<{rate:string}>(db,
      'SELECT rate FROM market_rates WHERE from_currency=? AND to_currency=? AND date=?',buy.currency,currency,buy.date)
    total=total.plus(new Money(buy.price).times(rate?.rate ?? 1))
  }
  return total.div(buys.length)
}

holdingRoutes.get('/holdings',async(c)=>{
  const accountId=c.req.query('account_id')
  if(!accountId) return c.notFound()
  const account=await getAccount(c.env.DB,accountId)
  if(!['investment','crypto'].includes(account.type)) return c.notFound()
  const report=await c.env.COMPUTE.getByName('report').report()
  const balance=report.accounts.find((item)=>item.id===account.id)
  const holdings=(balance?.holdings ?? []).filter((item)=>new Money(item.quantity).isPositive()) as HoldingPosition[]
  const costs=await Promise.all(holdings.map((item)=>averageCost(c.env.DB,account.id,item.id,account.currency)))
  const portfolioValue=new Money(balance?.balance ?? account.opening_balance)
  return c.html(<turbo-frame id={`account_${account.id}_holdings`}>
    <section class="bg-container p-5 rounded-xl shadow-border-xs space-y-4">
      <header class="flex items-center justify-between"><h2 class="font-medium text-lg">Holdings</h2>
        <Buttonish href={`/trades/new?account_id=${account.id}`} frame="modal" icon="plus">New holding</Buttonish></header>
      <div class="overflow-x-auto"><table class="table"><thead><tr><th>Name</th><th class="text-right">Weight</th><th class="text-right">Average cost</th><th class="text-right">Value</th><th class="text-right">Return</th></tr></thead>
        <tbody>
          <tr><td>Cash · {account.currency}</td><td class="text-right">{portfolioValue.isZero()?'0.0':new Money(balance?.cash ?? '0').div(portfolioValue).times(100).toFixed(1)}%</td>
            <td class="text-right">—</td><td class="text-right">{formatMoney(balance?.cash ?? '0',account.currency)}</td><td class="text-right">—</td></tr>
          {holdings.map((item,index)=>{
            const value=item.value ? new Money(item.value) : null
            const cost=costs[index]
            const costTotal=cost ? cost.times(item.quantity) : null
            const returned=value && costTotal ? value.minus(costTotal) : null
            const weight=value && !portfolioValue.isZero() ? value.div(portfolioValue).times(100).toFixed(1)+'%' : '—'
            return <tr><td><a class="link" href={`/holdings/${encodeURIComponent(item.id)}?account_id=${account.id}`} data-turbo-frame="drawer">{item.name || item.ticker}</a>
              <p class="text-xs text-secondary">{item.ticker} · {item.quantity} shares</p></td>
              <td class="text-right">{weight}</td><td class="text-right">{cost ? formatMoney(cost,account.currency) : '—'}</td>
              <td class="text-right">{value ? formatMoney(value,account.currency) : '—'}</td>
              <td class={`text-right ${returned?.isNegative()?'text-red-500':'text-green-600'}`}>{returned ? formatMoney(returned,account.currency) : '—'}</td></tr>
          })}
        </tbody></table></div>
      {!holdings.length && <Empty>No holdings yet. Add an investment trade to get started.</Empty>}
    </section>
  </turbo-frame>)
})

holdingRoutes.get('/holdings/:id',async(c)=>{
  const accountId=c.req.query('account_id')
  if(!accountId) return c.notFound()
  const [account,security]=await Promise.all([
    getAccount(c.env.DB,accountId),
    first<Security>(c.env.DB,'SELECT * FROM securities WHERE id=?',c.req.param('id')),
  ])
  if(!security) return c.notFound()
  const report=await c.env.COMPUTE.getByName('report').report()
  const accountBalance=report.accounts.find((item)=>item.id===account.id)
  const holding=accountBalance?.holdings.find((item)=>item.id===security.id)
  if(!holding || new Money(holding.quantity).isZero()) return c.notFound()
  const [cost,trades]=await Promise.all([
    averageCost(c.env.DB,account.id,security.id,account.currency),
    rows<Entry>(c.env.DB,"SELECT * FROM ledger WHERE account_id=? AND security_id=? AND kind='trade' ORDER BY date DESC,id DESC",account.id,security.id),
  ])
  const value=holding.value ? new Money(holding.value) : null
  const costTotal=cost ? cost.times(holding.quantity) : null
  const returned=value && costTotal ? value.minus(costTotal) : null
  const weight=value && accountBalance && !new Money(accountBalance.balance).isZero()
    ? value.div(accountBalance.balance).times(100).toFixed(2)+'%' : '—'
  return render(c,security.name,<Dialog title={security.name} subtitle={security.ticker} variant="drawer">
    <div class="space-y-4">
      <Panel title="Overview"><dl class="space-y-3 text-sm">
        <div class="flex justify-between"><dt class="text-secondary">Ticker</dt><dd>{security.ticker}</dd></div>
        <div class="flex justify-between"><dt class="text-secondary">Current market price</dt><dd>{holding.price ? formatMoney(holding.price,security.currency) : 'Unknown'}</dd></div>
        <div class="flex justify-between"><dt class="text-secondary">Portfolio weight</dt><dd>{weight}</dd></div>
        <div class="flex justify-between"><dt class="text-secondary">Average cost</dt><dd>{cost ? formatMoney(cost,account.currency) : 'Unknown'}</dd></div>
        <div class="flex justify-between"><dt class="text-secondary">Total return</dt><dd class={returned?.isNegative()?'text-red-500':'text-green-600'}>{returned ? formatMoney(returned,account.currency) : 'Unknown'}</dd></div>
      </dl></Panel>
      <Panel title="History">{trades.length ? <ul class="divide-y divide-tertiary">{trades.map((trade)=><li class="py-3 text-sm flex justify-between gap-3">
        <div><p>{trade.quantity?.startsWith('-')?'Sold':'Bought'} {new Money(trade.quantity ?? '0').abs().toString()} {security.ticker}</p><p class="text-xs text-secondary">{displayDate(trade.date)}</p></div>
        <span>{formatMoney(trade.amount,trade.currency)}</span></li>)}</ul> : <Empty>No trade history available for this holding.</Empty>}</Panel>
      <form method="post" action={`/holdings/${encodeURIComponent(security.id)}?account_id=${account.id}`} data-turbo-frame="_top"
        data-turbo-confirm={JSON.stringify({title:'Delete holding?',body:'This deletes all trades for this security in this account.',confirmText:'Delete',variant:'destructive'})}>
        <input type="hidden" name="account_id" value={account.id} />
        <input type="hidden" name="_method" value="delete" />
        <Buttonish type="submit" classes="text-red-600 border border-secondary">Delete holding</Buttonish>
      </form>
    </div>
  </Dialog>,200,{frame:'drawer'})
})

holdingRoutes.on(['DELETE','POST'],'/holdings/:id',async(c)=>{
  const data=c.req.method==='POST' ? await form(c) : {}
  const accountId=c.req.query('account_id') ?? data.account_id
  const account=await getAccount(c.env.DB,accountId)
  const security=await first<Security>(c.env.DB,'SELECT * FROM securities WHERE id=?',c.req.param('id'))
  if(!security) return c.notFound()
  const trades=await rows<{id:string}>(c.env.DB,"SELECT id FROM entries WHERE account_id=? AND security_id=? AND kind='trade'",account.id,security.id)
  await c.env.DB.batch([
    ...trades.map((trade)=>c.env.DB.prepare('DELETE FROM entries WHERE id=?').bind(trade.id)),
    c.env.DB.prepare('UPDATE ledger_revision SET revision=revision+1 WHERE id=1'),
  ])
  return redirect(c,'/accounts/'+account.id,'Holding deleted')
})
