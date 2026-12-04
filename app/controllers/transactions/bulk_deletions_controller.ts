import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'
import { InputError } from '../../models/application_record'
import { bulkTransactions } from '../../models/ledger'
import { backPath, form, redirect } from '../application_controller'
import { redirectToTransactionCalendar } from './calendar_navigation'

export const bulkDeletionRoutes = new Hono<Environment>()

bulkDeletionRoutes.post('/transactions/bulk_deletion', async (c) => {
  const data = await form(c)
  if (!Object.keys(data).some((name) => name.startsWith('bulk_delete['))) throw new InputError('Bulk deletion parameters are required.', 400)
  const count = await bulkTransactions(c.env.DB,{ids:data['bulk_delete[entry_ids][]'],action:'delete'},c.env.JOBS)
  const message = `${count} transaction${count === 1 ? '' : 's'} deleted`
  return redirectToTransactionCalendar(c, message) ?? redirect(c, backPath(c, '/transactions'), message)
})
