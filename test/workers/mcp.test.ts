/// <reference types="@cloudflare/vitest-plugin/types" />
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { env as workerEnv, exports as workerExports } from 'cloudflare:workers'
import { applyD1Migrations } from 'cloudflare:test'
import { beforeAll, describe, expect, test } from 'vitest'
import { digest } from '../../app/controllers/concerns/authentication'
import { first, sql, today, touchLedger } from '../../app/models/application_record'
import { insertEntry, saveAccount, saveTransaction, saveTransfer } from '../../app/models/ledger'
import type { Bindings } from '../../config/worker_types'

const env = workerEnv as unknown as Bindings & { TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] }
const host = 'http://ifinance.test'
const apiKey = 'mcp-test-api-key'
const worker = (workerExports as unknown as { default: Fetcher }).default
let accountId: string

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
  const password = await env.COMPUTE.getByName('passwords').hash('mcp-test-password')
  await sql(env.DB, "INSERT INTO users(id,email,name,password_hash,role,onboarded_at) VALUES ('mcp-owner','mcp-owner@test.local','MCP Owner',?,'owner',?)", password, new Date().toISOString()).run()
  await sql(env.DB, 'INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,?,?,?,?)', await digest(apiKey), 'mcp-test-key', 'mcp-owner', 'MCP test key', 'read').run()
  await env.DB.batch([
    sql(env.DB, "INSERT INTO categories(id,name,classification) VALUES ('mcp-food','Food','expense')"),
    sql(env.DB, "INSERT INTO categories(id,name,classification,parent_id) VALUES ('mcp-coffee','Coffee','expense','mcp-food')"),
    sql(env.DB, "INSERT INTO categories(id,name,classification) VALUES ('mcp-salary','Salary','income')"),
    sql(env.DB, "INSERT INTO tags(id,name) VALUES ('mcp-tag-food','Food')"),
    sql(env.DB, "INSERT INTO merchants(id,name) VALUES ('mcp-merchant-cafe','Local Cafe')"),
  ])
  accountId = await saveAccount(env.DB, {
    name: 'MCP Checking', type: 'depository', opening_balance: '1000000', currency: 'VND', opening_date: '2024-01-01',
  })
  await saveTransaction(env.DB, {
    name: 'Coffee Shop', account_id: accountId, date: today(), amount: '50000', nature: 'expense',
    category_id: 'mcp-coffee', merchant_id: 'mcp-merchant-cafe', tag_ids: ['mcp-tag-food'],
  })
  await saveTransaction(env.DB, {
    name: 'Monthly Salary', account_id: accountId, date: today(), amount: '500000', nature: 'income', category_id: 'mcp-salary',
  })
}, 20_000)

async function mcpClient(headers: Record<string, string>) {
  const transport = new StreamableHTTPClientTransport(new URL(`${host}/mcp`), {
    requestInit: { headers },
    fetch: (input, init) => worker.fetch(new Request(input, init)),
  })
  const client = new Client({ name: 'iFinance MCP integration test', version: '1.0.0' })
  await client.connect(transport)
  return client
}

describe('iFinance MCP server', () => {
  test('lists and calls the four read-only finance tools with a read-only API key', async () => {
    const before = await first<{ revision: number }>(env.DB, 'SELECT revision FROM ledger_revision WHERE id=1')
    const client = await mcpClient({ 'X-API-Key': apiKey })
    try {
      const listed = await client.listTools()
      expect(listed.tools.map((tool) => tool.name)).toEqual([
        'get_transactions', 'get_accounts', 'get_balance_sheet', 'get_income_statement',
      ])

      const transactions = await client.callTool({ name: 'get_transactions', arguments: { search: 'Coffee', page: 1, order: 'desc' } })
      expect(transactions.isError).not.toBe(true)
      expect(transactions.structuredContent).toMatchObject({
        transactions: [{ date: today(), currency: 'VND', formatted_amount: '50.000 ₫', classification: 'expense',
          account: 'MCP Checking', category: 'Coffee', merchant: 'Local Cafe', tags: ['Food'], is_transfer: false }],
        total_results: 1, page: 1, page_size: 50,
      })

      const accounts = await client.callTool({ name: 'get_accounts', arguments: {} })
      expect(accounts.isError).not.toBe(true)
      expect(accounts.structuredContent).toMatchObject({
        accounts: [{ name: 'MCP Checking', balance: '1450000', balance_formatted: '1.450.000 ₫',
          historical_balances: { end_date: today(), interval: '1 month', values: expect.arrayContaining(['1.450.000 ₫']) } }],
      })

      const balanceSheet = await client.callTool({ name: 'get_balance_sheet', arguments: {} })
      expect(balanceSheet.isError).not.toBe(true)
      expect(balanceSheet.structuredContent).toMatchObject({
        currency: 'VND', net_worth: { current: '1.450.000 ₫' },
        assets: { current: '1.450.000 ₫' }, liabilities: { current: '0 ₫' },
      })

      const incomeStatement = await client.callTool({
        name: 'get_income_statement', arguments: { start_date: today(), end_date: today() },
      })
      expect(incomeStatement.isError).not.toBe(true)
      expect(incomeStatement.structuredContent).toMatchObject({
        income: { total: '500.000 ₫' }, expense: { total: '50.000 ₫' },
        insights: { net_income: '450.000 ₫', savings_rate: '90%', median_monthly_income: '500.000 ₫',
          median_monthly_expenses: '50.000 ₫', avg_monthly_expenses: '50.000 ₫' },
      })
      expect(JSON.stringify(incomeStatement.structuredContent)).toContain('Coffee')
      expect(JSON.stringify(incomeStatement.structuredContent)).toContain('Food')

      const after = await first<{ revision: number }>(env.DB, 'SELECT revision FROM ledger_revision WHERE id=1')
      expect(after).toEqual(before)
    } finally {
      await client.close()
    }
  }, 30_000)

  test('paginates transactions in either date order and applies amount filters', async () => {
    await env.DB.batch([
      ...Array.from({ length: 51 }, (_, index) => insertEntry(env.DB, `mcp-page-${String(index).padStart(2, '0')}`, {
        accountId, date: today(), name: 'Pagination row', amount: String(index + 1), currency: 'VND',
      })),
      touchLedger(env.DB),
    ])
    const client = await mcpClient({ 'X-API-Key': apiKey })
    try {
      const firstPage = await client.callTool({
        name: 'get_transactions', arguments: { search: 'Pagination row', page: 1, order: 'asc' },
      })
      const lastPage = await client.callTool({
        name: 'get_transactions', arguments: { search: 'Pagination row', page: 2, order: 'asc' },
      })
      expect(firstPage.structuredContent).toMatchObject({ total_results: 51, page: 1, page_size: 50, total_pages: 2 })
      expect((firstPage.structuredContent as { transactions: { amount: string }[] }).transactions).toHaveLength(50)
      expect((firstPage.structuredContent as { transactions: { amount: string }[] }).transactions[0].amount).toBe('1')
      expect(lastPage.structuredContent).toMatchObject({ total_results: 51, page: 2, page_size: 50, total_pages: 2 })
      expect((lastPage.structuredContent as { transactions: { amount: string }[] }).transactions).toHaveLength(1)
      expect((lastPage.structuredContent as { transactions: { amount: string }[] }).transactions[0].amount).toBe('51')

      const greaterThan = await client.callTool({
        name: 'get_transactions',
        arguments: { search: 'Pagination row', amount: '50', amount_operator: 'greater', order: 'asc' },
      })
      expect(greaterThan.structuredContent).toMatchObject({ total_results: 1, transactions: [{ amount: '51' }] })
    } finally {
      await client.close()
    }
  })

  test('excludes marked transactions and ordinary transfers while counting loan payments as expenses', async () => {
    const loan = await saveAccount(env.DB, {
      name: 'MCP Loan', type: 'loan', opening_balance: '0', currency: 'VND', opening_date: '2024-01-01',
    })
    const savings = await saveAccount(env.DB, {
      name: 'MCP Savings', type: 'depository', opening_balance: '0', currency: 'VND', opening_date: '2024-01-01',
    })
    await saveTransfer(env.DB, { from_account_id: accountId, to_account_id: loan, amount: '100000', date: today() })
    await saveTransfer(env.DB, { from_account_id: accountId, to_account_id: savings, amount: '25000', date: today() })
    await saveTransaction(env.DB, {
      name: 'Excluded MCP expense', account_id: accountId, date: today(), amount: '700000', nature: 'expense', excluded: true,
    })

    const client = await mcpClient({ Authorization: `Bearer ${apiKey}` })
    try {
      const result = await client.callTool({
        name: 'get_income_statement', arguments: { start_date: today(), end_date: today() },
      })
      expect(result.structuredContent).toMatchObject({
        income: { total: '500.000 ₫' }, expense: { total: '151.326 ₫' },
        insights: { net_income: '348.674 ₫', savings_rate: '70%' },
      })
      expect(JSON.stringify(result.structuredContent)).not.toContain('700.000')
    } finally {
      await client.close()
    }
  })

  test('accepts bearer API keys and rejects missing, revoked, and inactive-user keys', async () => {
    const authorized = await worker.fetch(`${host}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: {} }),
    })
    expect(authorized.status).toBe(200)

    const missing = await worker.fetch(`${host}/mcp`, { method: 'POST', body: '{}' })
    expect(missing.status).toBe(401)

    const inactivePassword = await env.COMPUTE.getByName('passwords').hash('unused-password')
    await sql(env.DB, "INSERT INTO users(id,email,name,password_hash,role,active,onboarded_at) VALUES ('mcp-inactive','inactive@test.local','Inactive',?,'member',0,?)", inactivePassword, new Date().toISOString()).run()
    await sql(env.DB, 'INSERT INTO api_keys(digest,id,user_id,name,scope) VALUES (?,?,?,?,?)', await digest('inactive-api-key'), 'mcp-inactive-key', 'mcp-inactive', 'Inactive key', 'read').run()
    const inactive = await worker.fetch(`${host}/mcp`, { method: 'POST', headers: { 'X-API-Key': 'inactive-api-key' }, body: '{}' })
    expect(inactive.status).toBe(401)

    const revokedKey = 'revoked-mcp-api-key'
    await sql(env.DB, 'INSERT INTO api_keys(digest,id,user_id,name,scope,revoked_at) VALUES (?,?,?,?,?,?)',
      await digest(revokedKey), 'mcp-revoked-key', 'mcp-owner', 'Revoked key', 'read', new Date().toISOString()).run()
    const revoked = await worker.fetch(`${host}/mcp`, { method: 'POST', headers: { 'X-API-Key': revokedKey }, body: '{}' })
    expect(revoked.status).toBe(401)
  })

  test('returns tool-level validation errors without exposing server internals', async () => {
    const client = await mcpClient({ Authorization: `Bearer ${apiKey}` })
    try {
      const result = await client.callTool({ name: 'get_income_statement', arguments: { start_date: '2026-02-30', end_date: '2026-03-01' } })
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result.content)).toContain('valid date')
      expect(JSON.stringify(result.content)).not.toContain('SQL')
    } finally {
      await client.close()
    }
  })
})
