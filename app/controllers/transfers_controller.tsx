import { Hono } from 'hono'
import { Dialog } from '../components/DS/buttonish'
import { ActivityEntry } from '../components/UI/account/activity_entry'
import { familyToday, first, InputError, rows, sql, touchLedger } from '../models/application_record'
import { familyAccounts, saveTransfer, transferEntries, type Category } from '../models/ledger'
import { unmatchTransfer } from '../models/transfer/matcher'
import { TransactionRow } from '../views/transactions/_table'
import { TransferForm, type TransferDraft } from '../views/transfers/_form'
import { TransferDrawer, type TransferLeg } from '../views/transfers/show'
import { backPath, form, noticePath, redirect, render, type AppContext } from './application_controller'
import { redirectToTransactionCalendar } from './transactions/calendar_navigation'
import type { Environment } from '../../config/worker_types'

export const transferRoutes = new Hono<Environment>()
const streamType = 'text/vnd.turbo-stream.html'
const streamHeaders = { 'Content-Type': streamType + '; charset=UTF-8', Vary: 'Accept' }

async function transferModal(c: AppContext, draft?: TransferDraft, error?: string) {
  const [accounts, today] = await Promise.all([familyAccounts(c.env.DB), familyToday(c.env.DB)])
  const modal = <Dialog title="New transfer"><TransferForm accounts={accounts} today={today} draft={draft} error={error} /></Dialog>
  if (error && c.req.header('Turbo-Frame') !== 'modal' && c.req.header('Accept')?.includes(streamType)) {
    return c.html(<turbo-stream action="replace" target="modal"><template>{modal}</template></turbo-stream>, 422, streamHeaders)
  }
  return render(c, 'New transfer', modal, error ? 422 : 200, { frame:'modal' })
}

async function getTransfer(db: D1Database, id: string) {
  const transfer = await first<{ notes: string | null; inflow_entry_id: string | null; outflow_entry_id: string | null }>(
    db, 'SELECT notes,inflow_entry_id,outflow_entry_id FROM transfers WHERE id=?', id)
  if (!transfer) throw new InputError('Transfer not found.', 404)
  const entries = await rows<TransferLeg>(db, `SELECT e.*,a.name AS account_name,a.type AS account_type,a.classification AS account_classification
    FROM entries e JOIN accounts a ON a.id=e.account_id WHERE e.transfer_id=?
      AND a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)`, id)
  const outflow = entries.find((entry) => transfer.outflow_entry_id ? entry.id === transfer.outflow_entry_id : !entry.amount.startsWith('-'))
  const inflow = entries.find((entry) => transfer.inflow_entry_id ? entry.id === transfer.inflow_entry_id : entry.amount.startsWith('-'))
  if (!outflow || !inflow) throw new InputError('Transfer not found.', 404)
  return { outflow, inflow, notes:transfer.notes }
}

transferRoutes.get('/transfers/new', (c) => transferModal(c))

transferRoutes.get('/transfers/:id', async (c) => {
  const id = c.req.param('id')
  const transfer = await getTransfer(c.env.DB, id)
  const categories = transfer.inflow.account_type === 'loan' ? await rows<Category>(c.env.DB,
    "SELECT * FROM categories WHERE classification='expense' ORDER BY name COLLATE NOCASE") : []
  return render(c, 'Transfer', <TransferDrawer id={id} {...transfer} categories={categories} />, 200, { frame:'drawer' })
})

transferRoutes.post('/transfers', async (c) => {
  const data = await form(c)
  function field(name: keyof TransferDraft) {
    const value = data[`transfer[${name}]`] ?? data[name]
    return typeof value === 'string' ? value : undefined
  }
  const draft: TransferDraft = {
    from_account_id:field('from_account_id'), to_account_id:field('to_account_id'), date:field('date'), amount:field('amount'),
  }
  try {
    await saveTransfer(c.env.DB, draft)
  } catch (error) {
    if (!(error instanceof InputError) || error.status !== 422 || c.req.header('Accept')?.includes('application/json')) throw error
    return transferModal(c, draft, error.message)
  }

  const destination = backPath(c, '/transactions')
  if (c.req.header('Accept')?.includes(streamType)) {
    return c.html(<turbo-stream action="redirect" target={noticePath(destination, 'Transfer created')}><template></template></turbo-stream>, 200, streamHeaders)
  }
  return redirect(c, destination, 'Transfer created')
})

async function updateTransfer(c: AppContext, id: string, data: Record<string, string | string[]>) {
  const db = c.env.DB
  const { outflow } = await getTransfer(db, id)
  const destination = backPath(c, '/transactions')
  if (data['transfer[status]'] === 'rejected') {
    await unmatchTransfer(db, id, true)
    return redirect(c, destination, 'Transfer updated')
  }

  const category = data['transfer[category_id]'] || null
  const notes = data['transfer[notes]'] ?? null
  if (Array.isArray(category) || Array.isArray(notes)) throw new InputError('Invalid transfer details.')
  const confirmed = data['transfer[status]'] === 'confirmed'
  await db.batch([
    sql(db, 'UPDATE transfers SET notes=?,status=CASE WHEN ? THEN \'confirmed\' ELSE status END WHERE id=?', notes, Number(confirmed), id),
    sql(db, 'UPDATE entries SET category_id=? WHERE id=? AND transfer_id=?', category, outflow.id, id),
    touchLedger(db),
  ])
  const calendar = redirectToTransactionCalendar(c, 'Transfer updated')
  if (calendar) return calendar
  if (c.req.header('Accept')?.includes(streamType)) {
    const entries = await transferEntries(db, id)
    const accountActivity = /^\/accounts\/[^/?]+(?:\?|$)/.test(destination)
    return c.html(<>{entries.map((entry) => <turbo-stream action="replace" target={`entry_${entry.id}`}>
      <template>{accountActivity ? <ActivityEntry entry={entry} /> : <TransactionRow entry={entry} />}</template>
    </turbo-stream>)}</>, 200, streamHeaders)
  }
  return redirect(c, destination, 'Transfer updated')
}

async function removeTransfer(c: AppContext, id: string) {
  await getTransfer(c.env.DB, id)
  await unmatchTransfer(c.env.DB, id)
  return redirectToTransactionCalendar(c, 'Transfer removed') ?? redirect(c, backPath(c, '/transactions'), 'Transfer removed')
}

transferRoutes.on(['PUT', 'PATCH', 'POST'], '/transfers/:id', async (c) => {
  const id = c.req.param('id')
  const data = await form(c)
  if (data._method === 'delete') return removeTransfer(c, id)
  return updateTransfer(c, id, data)
})
transferRoutes.delete('/transfers/:id', (c) => removeTransfer(c, c.req.param('id')))
