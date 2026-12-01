import { Hono } from 'hono'
import { InputError, rows, today } from '../models/application_record'
import { form, redirect, render } from './application_controller'
import { allAccounts, deleteEntry, getEntry, saveTrade, type Security } from '../models/ledger'
import type { Environment } from '../../config/worker_types'
import { accountOptions, Empty, Field, Heading, Panel, PostButton, Select } from '../views/layouts/application'

export const tradeRoutes = new Hono<Environment>()

async function tradeForm(c: Parameters<typeof render>[0], id?: string, accountId?: string) {
  const [accounts, securities, entry] = await Promise.all([allAccounts(c.env.DB), rows<Security>(c.env.DB, 'SELECT * FROM securities ORDER BY ticker'),
    id ? getEntry(c.env.DB, id) : undefined])
  if (entry && entry.kind !== 'trade') throw new InputError('Trade not found.', 404)
  const eligible = accounts.filter((account) => ['investment', 'crypto'].includes(account.type))
  const title = entry ? 'Edit trade' : 'New trade'
  const action = entry ? `/trades/${entry.id}` : '/trades'
  return render(c, title, <>
    <Heading title={title} />
    <Panel>{eligible.length && securities.length
      ? <form method="post" action={action} class="grid max-w-3xl gap-3 sm:grid-cols-2">
        <Select name="account_id" label="Account" options={accountOptions(eligible)} selected={entry?.account_id ?? accountId} required />
        <Select name="security_id" label="Security" options={securities.map((s) => ({ value: s.id, label: s.ticker + ' · ' + s.name }))} selected={entry?.security_id} required />
        <Select name="side" label="Action" options={[{ value: 'buy', label: 'Buy' }, { value: 'sell', label: 'Sell' }]} selected={entry?.quantity?.startsWith('-') ? 'sell' : 'buy'} />
        <Field name="date" label="Date" type="date" value={entry?.date ?? today()} required />
        <Field name="quantity" label="Quantity" value={entry?.quantity?.replace('-', '')} inputMode="decimal" required />
        <Field name="price" label="Price" value={entry?.price ?? undefined} inputMode="decimal" required />
        <div><button class="button">Save trade</button></div>
      </form> : <Empty>Create an investment account and add a security first.</Empty>}</Panel>
    {entry && <Panel><PostButton action={action + '/delete'} danger>Delete trade</PostButton></Panel>}
  </>)
}
tradeRoutes.get('/trades/new', (c) => tradeForm(c,undefined,c.req.query('account_id')))
tradeRoutes.get('/trades/:id', (c) => tradeForm(c, c.req.param('id')))
tradeRoutes.post('/trades', async (c) => { await saveTrade(c.env.DB, await form(c)); return redirect(c, '/investments') })
tradeRoutes.post('/trades/:id', async (c) => { await saveTrade(c.env.DB, await form(c), c.req.param('id')); return redirect(c, '/investments') })
tradeRoutes.post('/trades/:id/delete', async (c) => {
  const entry = await getEntry(c.env.DB, c.req.param('id'))
  if (entry.kind !== 'trade') throw new InputError('Trade not found.', 404)
  await deleteEntry(c.env.DB, entry.id)
  return redirect(c, '/investments')
})
