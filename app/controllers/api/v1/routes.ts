import { Hono } from 'hono'
import { apiAuth } from '../../concerns/authentication'
import { first, InputError, pageParams, pagination } from '../../../models/application_record'
import { form, jsonObject } from '../../application_controller'
import { deleteEntry, queryEntries, saveTransaction, serializeTransaction, transactionDetail, transactionEntryId } from '../../../models/ledger'
import { autoMatchTransfer } from '../../../models/transfer/matcher'
import { formatMoney, Money } from '../../../../lib/money'
import type { Environment } from '../../../../config/worker_types'

export const api = new Hono<Environment>()
api.use('/api/v1/accounts/*', apiAuth)
api.use('/api/v1/transactions/*', apiAuth)
api.use('/api/v1/usage', apiAuth)

function apiPageParams(query: Record<string, string>) {
  // Rails reads these parameters with String#to_i before handing them to Pagy.
  return pageParams({
    page: String(Number.parseInt(query.page ?? '', 10)),
    per_page: String(Number.parseInt(query.per_page ?? '', 10)),
  })
}

api.get('/api/v1/accounts', async (c) => {
  const { page: requestedPage, perPage } = apiPageParams(c.req.query())
  const { accounts } = await c.env.COMPUTE.getByName('report').report()
  const visible=accounts.filter((account)=>account.status==='active'||account.status==='draft')
  const page = Math.min(requestedPage, pagination(requestedPage, perPage, visible.length).total_pages)
  const data = visible.slice((page - 1) * perPage, page * perPage)
  return c.json({
    accounts: data.map((account) => ({
      id: account.id, name: account.name, balance: formatMoney(account.balance, account.currency), currency: account.currency,
      classification: account.classification, account_type: account.type,
    })),
    pagination: pagination(page, perPage, visible.length),
  })
})
api.get('/api/v1/transactions', async (c) => {
  const query = c.req.query()
  const { page, perPage } = apiPageParams(query)
  query.page = String(page)
  query.per_page = String(perPage)
  const multiple = c.req.queries()
  const arrays: Record<string, string[]> = {}
  for (const key of ['account_ids', 'category_ids', 'merchant_ids', 'tag_ids']) {
    const items = multiple[key + '[]'] ?? (query[key] === undefined ? [] : [query[key]])
    if (items.length) arrays[key] = items
  }
  const result = await queryEntries(c.env.DB, query, arrays, false, { lastPageOnOverflow:true })
  return c.json({ transactions: result.entries.map(serializeTransaction), pagination: result.pagination })
})
api.get('/api/v1/transactions/:id', async (c) => {
  const entry = await transactionDetail(c.env.DB, c.req.param('id'))
  if (entry.kind !== 'transaction' && entry.kind !== 'transfer') throw new InputError('Transaction not found', 404)
  return c.json(serializeTransaction(entry))
})
const createFields = ['account_id', 'date', 'amount', 'name', 'description', 'notes', 'currency', 'category_id', 'merchant_id', 'nature', 'tag_ids']
const updateFields = createFields.filter((field) => field !== 'account_id' && field !== 'currency')

async function transactionParams(c: Parameters<typeof jsonObject>[0], fields: string[]) {
  let input: Record<string, unknown>
  const contentType = c.req.header('Content-Type')?.split(';')[0].trim().toLowerCase()
  if (contentType === 'application/x-www-form-urlencoded' || contentType === 'multipart/form-data') {
    const data = await form(c)
    if (!Object.keys(data).some((key) => key.startsWith('transaction[')))
      throw new InputError('Missing transaction object', 400)
    input = {}
    for (const field of fields) {
      const value = data[`transaction[${field}]${field === 'tag_ids' ? '[]' : ''}`]
      input[field] = field === 'tag_ids' ? (typeof value === 'string' ? [value] : value)
        : (Array.isArray(value) ? value.at(-1) : value)
    }
  } else {
    const { transaction } = await jsonObject(c)
    if (!transaction || typeof transaction !== 'object' || Array.isArray(transaction))
      throw new InputError('Missing transaction object', 400)
    input = transaction as Record<string, unknown>
  }
  return Object.fromEntries(fields.flatMap<[string, unknown]>((field) => {
    if (!Object.hasOwn(input, field)) return []
    const value = input[field]
    if (field === 'tag_ids') return Array.isArray(value) ? [[field, value]] : []
    return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? [[field, value]] : []
  }))
}

function blank(value: unknown) {
  return value === null || value === undefined || value === false ||
    (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length)
}

function amountFromParams(value: unknown) {
  if (blank(value)) return '0'
  if (typeof value !== 'number' && typeof value !== 'string') throw new InputError('Amount is invalid.')
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new InputError('Amount is outside the supported range.')
    return new Money(value).toFixed()
  }
  const numberPrefix = /^[+-]?(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:e[+-]?\d(?:_?\d)*)?/i.exec(value.trim())?.[0]
  const amount = numberPrefix ? Number(numberPrefix.replaceAll('_', '')) : 0
  if (!Number.isFinite(amount)) throw new InputError('Amount is outside the supported range.')
  return new Money(amount).toFixed()
}

api.post('/api/v1/transactions', async (c) => {
  const data = await transactionParams(c, createFields)
  if(typeof data.account_id!=='string'||!data.account_id.trim())
    return c.json({error:'validation_failed',message:'Account ID is required',errors:['Account ID is required']},422)
  const requestedCurrency = data.currency === false ? undefined : data.currency
  const family = requestedCurrency === undefined
    ? await first<{ currency: string }>(c.env.DB, 'SELECT currency FROM family_preferences WHERE id=1')
    : undefined
  const id = await saveTransaction(c.env.DB, {
    ...data,
    date: data.date ?? '',
    amount: amountFromParams(data.amount),
    currency: requestedCurrency ?? family?.currency ?? 'VND',
  })
  await autoMatchTransfer(c.env.DB,id)
  return c.json(serializeTransaction(await transactionDetail(c.env.DB, id)), 201)
})
api.on(['PUT', 'PATCH'], '/api/v1/transactions/:id', async (c) => {
  const entryId=await transactionEntryId(c.env.DB,c.req.param('id'))
  const data = await transactionParams(c, updateFields)
  if (blank(data.amount)) {
    delete data.amount
    delete data.nature
  } else {
    data.amount = amountFromParams(data.amount)
  }
  for(const field of ['category_id','merchant_id','tag_ids']) {
    if (blank(data[field])) delete data[field]
  }
  const id = await saveTransaction(c.env.DB, data, entryId, { allowTransfer: true })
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
