import { Hono } from 'hono'
import { apiAuth } from '../../concerns/authentication'
import { InputError, pageParams, pagination } from '../../../models/application_record'
import { jsonObject } from '../../application_controller'
import { deleteEntry, queryEntries, saveTransaction, serializeTransaction, transactionDetail } from '../../../models/ledger'
import { autoMatchTransfer } from '../../../models/transfer/matcher'
import { formatMoney } from '../../../../lib/money'
import type { Environment } from '../../../../config/worker_types'

export const api = new Hono<Environment>()
api.use('/api/v1/accounts/*', apiAuth)
api.use('/api/v1/transactions/*', apiAuth)
api.use('/api/v1/usage', apiAuth)

api.get('/api/v1/accounts', async (c) => {
  const { page, perPage } = pageParams(c.req.query())
  const { accounts } = await c.env.COMPUTE.getByName('report').report()
  const data = accounts.filter((account) => account.active).slice((page - 1) * perPage, page * perPage)
  return c.json({
    accounts: data.map((account) => ({
      id: account.id, name: account.name, balance: formatMoney(account.balance, account.currency), currency: account.currency,
      classification: account.classification, account_type: account.type,
    })),
    pagination: pagination(page, perPage, accounts.filter((account) => account.active).length),
  })
})
api.get('/api/v1/transactions', async (c) => {
  const query = c.req.query()
  const multiple = c.req.queries()
  const arrays: Record<string, string[]> = {}
  for (const key of ['account_ids', 'category_ids', 'merchant_ids', 'tag_ids']) {
    const items = multiple[key + '[]'] ?? multiple[key]
    if (items?.length) arrays[key] = items.flatMap((value) => value.split(','))
  }
  const result = await queryEntries(c.env.DB, query, arrays)
  return c.json({ transactions: result.entries.map(serializeTransaction), pagination: result.pagination })
})
api.get('/api/v1/transactions/:id', async (c) => {
  const entry = await transactionDetail(c.env.DB, c.req.param('id'))
  if (entry.kind !== 'transaction' && entry.kind !== 'transfer') throw new InputError('Transaction not found', 404)
  return c.json(serializeTransaction(entry))
})
async function params(c: Parameters<typeof jsonObject>[0]) {
  const data = await jsonObject(c)
  if (!data.transaction || typeof data.transaction !== 'object' || Array.isArray(data.transaction))
    throw new InputError('Missing transaction object', 400)
  return data.transaction as Record<string, unknown>
}
api.post('/api/v1/transactions', async (c) => {
  const data = await params(c)
  const id = await saveTransaction(c.env.DB, { ...data, currency: data.currency ?? 'VND' })
  await autoMatchTransfer(c.env.DB,id)
  return c.json(serializeTransaction(await transactionDetail(c.env.DB, id)), 201)
})
api.on(['PUT', 'PATCH'], '/api/v1/transactions/:id', async (c) => {
  const id = await saveTransaction(c.env.DB, await params(c), c.req.param('id'))
  await autoMatchTransfer(c.env.DB,id)
  return c.json(serializeTransaction(await transactionDetail(c.env.DB, id)))
})
api.delete('/api/v1/transactions/:id', async (c) => {
  const entry = await transactionDetail(c.env.DB, c.req.param('id'))
  if (entry.kind !== 'transaction' && entry.kind !== 'transfer') throw new InputError('Transaction not found', 404)
  await deleteEntry(c.env.DB, entry.id)
  return c.json({ message: 'Transaction deleted successfully' })
})
api.get('/api/v1/usage', (c) => {
  const apiKey = c.get('apiKey')
  if (!apiKey) return c.json({ authentication_method: 'oauth', message: 'Detailed usage tracking is available for API key authentication' })
  return c.json({
    api_key: { ...apiKey, scopes: [c.get('apiScope')] },
    rate_limit: { tier: 'noop', limit: null, current_count: 0, remaining: null, reset_in_seconds: 0, reset_at: new Date().toISOString() },
  })
})
