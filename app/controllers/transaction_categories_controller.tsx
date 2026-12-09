import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { form, backPath, redirect, type AppContext } from './application_controller'
import { InputError } from '../models/application_record'
import { saveTransaction, transactionDetail } from '../models/ledger'
import { redirectToTransactionCalendar } from './transactions/calendar_navigation'
import { transactionEntryParams } from './transactions/entry_params'
import { categoryRulePrompt, categoryUpdateStream, rulePromptRedirect } from './transactions/category_update'
import { transactionCategoryEditable } from '../views/transactions/_transaction_category'

export const transactionCategoryRoutes = new Hono<Environment>()
const stream = 'text/vnd.turbo-stream.html'
const wantsStream = (c: AppContext) => c.req.header('Accept')?.includes(stream)

transactionCategoryRoutes.on(['PATCH', 'PUT', 'POST'], '/transactions/:transaction_id/category', async (c) => {
  const db = c.env.DB
  const previous = await transactionDetail(db, c.req.param('transaction_id'))
  if (!transactionCategoryEditable(previous)) throw new InputError('Transaction not found.', 404)
  const { fields, type, entryableId } = transactionEntryParams(await form(c))
  if (type !== undefined && type !== 'Transaction') throw new InputError('Invalid transaction type.')
  if (entryableId !== undefined && entryableId !== previous.id && entryableId !== previous.transaction_id)
    throw new InputError('Transaction not found.', 404)
  const id = await saveTransaction(db, { category_id: fields.category_id }, previous.id, { allowTransfer: Boolean(previous.transfer_id) })
  const entry = await transactionDetail(db, id)
  const prompt = await categoryRulePrompt(c, entry, previous.category_id)
  const calendar = redirectToTransactionCalendar(c, 'Category updated')
  if (calendar) return calendar
  if (wantsStream(c)) return categoryUpdateStream(c, entry, prompt)
  if (prompt) return rulePromptRedirect(c, id, prompt)
  return redirect(c, backPath(c, `/transactions/${id}`), 'Category updated')
})
