import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { InputError } from '../models/application_record'
import { createTransferMatch, matchTransfer, transferCandidates, transferMatchAccounts, transferMatchEntry } from '../models/transfer/matcher'
import { TransferMatchModal } from '../views/transfer_matches/new'
import type { MatchSelection } from '../views/transfer_matches/_matching_fields'
import { backPath, form, redirect, render, type AppContext } from './application_controller'

export const transferMatchRoutes = new Hono<Environment>()
const streamType = 'text/vnd.turbo-stream.html'

async function showMatcher(c: AppContext, id: string, selection?: MatchSelection, error?: InputError) {
  const db = c.env.DB
  const entry = await transferMatchEntry(db, id)
  const [candidates, accounts] = await Promise.all([transferCandidates(db, entry), transferMatchAccounts(db, entry)])
  const modal = <TransferMatchModal entry={entry} candidates={candidates} accounts={accounts} selection={selection} error={error?.message}
    locale={c.get('user').family_locale} />
  const status = error?.status === 409 ? 409 : error ? 422 : 200
  if (error && c.req.header('Turbo-Frame') !== 'modal' && c.req.header('Accept')?.includes(streamType)) {
    return c.html(<turbo-stream action="replace" target="modal"><template>{modal}</template></turbo-stream>, status,
      { 'Content-Type':streamType + '; charset=UTF-8', Vary:'Accept, Turbo-Frame' })
  }
  return render(c, 'Match transfer or payment', modal, status, { frame:'modal' })
}

transferMatchRoutes.get('/transactions/:id/transfer_match/new', (c) => showMatcher(c, c.req.param('id')))
transferMatchRoutes.post('/transactions/:id/transfer_match', async (c) => {
  const id = c.req.param('id')
  const data = await form(c)
  const entry = await transferMatchEntry(c.env.DB, id)
  const method = data['transfer_match[method]']
  const target = data['transfer_match[target_account_id]']
  const match = data['transfer_match[matched_entry_id]']
  try {
    if (method === 'new') await createTransferMatch(c.env.DB,entry,target,c.env.JOBS)
    else await matchTransfer(c.env.DB,entry,match,c.env.JOBS)
  } catch (error) {
    if (!(error instanceof InputError) || ![409,422].includes(error.status) || c.req.header('Accept')?.includes('application/json')) throw error
    return showMatcher(c, id, { method:typeof method === 'string' ? method : undefined,
      target:typeof target === 'string' ? target : undefined, match:typeof match === 'string' ? match : undefined }, error)
  }
  return redirect(c, backPath(c, '/transactions'), 'Transfer created')
})
