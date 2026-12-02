import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { familyToday, InputError, date, first, rows } from '../application_record'
import { queryEntries } from '../ledger'
import type { Category, Entry } from '../ledger'
import type { FinanceCompute } from '../../services/finance_compute'
import { periodStart } from '../period'
import { formatMoney, Money } from '../../../lib/money'

const toolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const timeSeriesSchema = z.object({
  start_date: z.string(), end_date: z.string(), interval: z.string(), values: z.array(z.string()),
})
const transactionOutputSchema = z.object({
  transactions: z.array(z.object({
    date: z.string(), amount: z.string(), currency: z.string(), formatted_amount: z.string(),
    classification: z.enum(['income', 'expense']), account: z.string(), category: z.string().nullable(),
    merchant: z.string().nullable(), tags: z.array(z.string()), is_transfer: z.boolean(),
  })),
  total_results: z.number(), page: z.number(), page_size: z.number(), total_pages: z.number(),
  total_income: z.string(), total_expenses: z.string(),
})
const accountsOutputSchema = z.object({
  as_of_date: z.string(),
  accounts: z.array(z.object({
    name: z.string(), balance: z.string(), currency: z.string(), balance_formatted: z.string(),
    classification: z.enum(['asset', 'liability']), type: z.string(), start_date: z.string(),
    status: z.enum(['active', 'draft', 'inactive']), historical_balances: timeSeriesSchema,
  })),
})
const balanceSheetOutputSchema = z.object({
  as_of_date: z.string(), oldest_account_start_date: z.string(), currency: z.string(),
  net_worth: z.object({ current: z.string(), monthly_history: timeSeriesSchema }),
  assets: z.object({ current: z.string(), monthly_history: timeSeriesSchema }),
  liabilities: z.object({ current: z.string(), monthly_history: timeSeriesSchema }),
  insights: z.object({ debt_to_asset_ratio: z.string() }),
})
const categoryOutputSchema = z.object({
  name: z.string(), total: z.string(), percentage_of_total: z.string(),
  subcategory_totals: z.array(z.object({ name: z.string(), total: z.string(), percentage_of_total: z.string() })),
})
const incomeStatementOutputSchema = z.object({
  currency: z.string(), period: z.object({ start_date: z.string(), end_date: z.string() }),
  income: z.object({ total: z.string(), by_category: z.array(categoryOutputSchema) }),
  expense: z.object({ total: z.string(), by_category: z.array(categoryOutputSchema) }),
  insights: z.object({
    net_income: z.string(), savings_rate: z.string(), median_monthly_income: z.string(),
    median_monthly_expenses: z.string(), avg_monthly_expenses: z.string(),
  }),
})

type ToolResult = Record<string, unknown>
type IncomeEntry = Pick<Entry, 'id' | 'date' | 'amount' | 'currency' | 'category_id' | 'transfer_id' | 'kind' | 'transaction_kind' | 'excluded'> & {
  account_type: string
  status: string
}
type MonthlyTotals = { income: InstanceType<typeof Money>; expense: InstanceType<typeof Money> }

function structured<T extends ToolResult>(value: T) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent: value }
}

async function toolCall<T extends ToolResult>(name: string, action: () => Promise<T>) {
  try {
    return structured(await action())
  } catch (error) {
    if (!(error instanceof InputError)) console.error('MCP tool failed', { tool: name, error: error instanceof Error ? error.name : 'UnknownError' })
    return {
      isError: true,
      content: [{ type: 'text' as const, text: error instanceof InputError ? error.message : 'Unable to complete this financial data request.' }],
    }
  }
}

export function registerFinanceTools(server: McpServer, db: D1Database, compute: DurableObjectStub<FinanceCompute>) {
  server.registerTool('get_transactions', {
    title: 'Search transactions',
    description: 'Search household transactions and transfers with optional date, account, category, merchant, tag, amount, and text filters. Results are ordered by date and paginated 50 at a time.',
    inputSchema: z.object({
      page: z.number().int().min(1).max(999_999).default(1),
      order: z.enum(['asc', 'desc']).default('desc'),
      search: z.string().max(200).optional(),
      amount: z.union([z.string().max(50), z.number().finite()]).optional(),
      amount_operator: z.enum(['equal', 'less', 'greater']).optional(),
      start_date: z.string().optional(), end_date: z.string().optional(),
      accounts: z.array(z.string().max(120)).max(25).optional(),
      categories: z.array(z.string().max(120)).max(25).optional(),
      merchants: z.array(z.string().max(120)).max(25).optional(),
      tags: z.array(z.string().max(120)).max(25).optional(),
    }),
    outputSchema: transactionOutputSchema,
    annotations: toolAnnotations,
  }, async (args) => toolCall('get_transactions', async () => {
    const startDate = args.start_date === undefined ? undefined : date(args.start_date)
    const endDate = args.end_date === undefined ? undefined : date(args.end_date)
    if (startDate && endDate && startDate > endDate) throw new InputError('Start date must be on or before end date.')
    if ((args.amount === undefined) !== (args.amount_operator === undefined))
      throw new InputError('Amount and amount_operator must be provided together.')
    const amount = args.amount === undefined ? undefined : String(args.amount)
    const query: Record<string, string> = {
      page: String(args.page), per_page: '50',
      ...(args.search ? { search: args.search } : {}),
      ...(amount ? { amount, amount_operator: args.amount_operator! } : {}),
      ...(startDate ? { start_date: startDate } : {}), ...(endDate ? { end_date: endDate } : {}),
    }
    const results = await queryEntries(db, query, {
      accounts: args.accounts ?? [], categories: args.categories ?? [],
      merchants: args.merchants ?? [], tags: args.tags ?? [],
    }, false, { web: true, order: args.order })
    return {
      transactions: results.entries.map((entry) => {
        const amountValue = new Money(entry.amount).abs()
        const tags = JSON.parse(entry.tags_json) as { name: string }[]
        return {
          date: entry.date, amount: amountValue.toFixed(), currency: entry.currency,
          formatted_amount: formatMoney(amountValue, entry.currency),
          classification: new Money(entry.amount).isNegative() ? 'income' as const : 'expense' as const,
          account: entry.account_name, category: entry.category_name, merchant: entry.merchant_name,
          tags: tags.map((tag) => tag.name), is_transfer: Boolean(entry.transfer_id),
        }
      }),
      total_results: results.pagination.total_count, page: results.pagination.page, page_size: 50,
      total_pages: results.pagination.total_pages,
      total_income: formatMoney(results.totals.income, results.totals.currency),
      total_expenses: formatMoney(results.totals.expenses, results.totals.currency),
    }
  }))

  server.registerTool('get_accounts', {
    title: 'Get accounts',
    description: 'List household accounts with current balances and monthly balance history for up to five years.',
    inputSchema: z.object({}), outputSchema: accountsOutputSchema, annotations: toolAnnotations,
  }, async () => toolCall('get_accounts', async () => {
    const asOfDate = await familyToday(db)
    const oldestDate = periodStart(asOfDate, 'last_5_years')
    const report = await compute.reportWithHistory(oldestDate)
    const histories = new Map<string, { date: string; balance: string }[]>()
    for (const account of report.accounts) histories.set(account.id, [])
    for (const point of report.history ?? []) {
      for (const account of point.accounts) histories.get(account.id)?.push({ date: point.date, balance: account.balance })
    }
    return {
      as_of_date: asOfDate,
      accounts: report.accounts.map((account) => {
        const startDate = account.opening_date < oldestDate ? oldestDate : account.opening_date
        const points = (histories.get(account.id) ?? []).filter((point) => point.date >= startDate)
        return {
          name: account.name, balance: account.balance, currency: account.currency,
          balance_formatted: formatMoney(account.balance, account.currency), classification: account.classification,
          type: account.type, start_date: account.opening_date, status: account.status==='active'?'active' as const:account.status==='draft'?'draft' as const:'inactive' as const,
          historical_balances: {
            start_date: points[0]?.date ?? asOfDate, end_date: asOfDate, interval: '1 month',
            values: points.map((point) => formatMoney(point.balance, account.currency)),
          },
        }
      }),
    }
  }))

  server.registerTool('get_balance_sheet', {
    title: 'Get balance sheet',
    description: 'Get current household net worth, assets, liabilities, five-year monthly history, and debt-to-asset ratio.',
    inputSchema: z.object({}), outputSchema: balanceSheetOutputSchema, annotations: toolAnnotations,
  }, async () => toolCall('get_balance_sheet', async () => {
    const asOfDate = await familyToday(db)
    const fiveYearsAgo = periodStart(asOfDate, 'last_5_years')
    const oldest = await first<{ date: string | null }>(db, 'SELECT MIN(date) AS date FROM ledger')
    const oldestDate = oldest?.date && oldest.date > fiveYearsAgo ? oldest.date : fiveYearsAgo
    const report = await compute.reportWithHistory(oldestDate)
    const { currency } = report
    const points = report.history ?? []
    const series = (value: (point: NonNullable<DashboardHistory>[number]) => string) => ({
      start_date: points[0]?.date ?? asOfDate, end_date: asOfDate, interval: '1 month',
      values: points.map((point) => formatMoney(value(point), currency)),
    })
    const ratio = new Money(report.assets).isZero()
      ? (new Money(report.liabilities).isZero() ? '0%' : 'N/A')
      : new Money(report.liabilities).div(report.assets).times(100).toFixed(0) + '%'
    return {
      as_of_date: asOfDate, oldest_account_start_date: oldest?.date ?? asOfDate, currency,
      net_worth: { current: formatMoney(report.net, currency), monthly_history: series((point) => point.net) },
      assets: { current: formatMoney(report.assets, currency), monthly_history: series((point) => point.assets) },
      liabilities: { current: formatMoney(report.liabilities, currency), monthly_history: series((point) => point.liabilities) },
      insights: { debt_to_asset_ratio: ratio },
    }
  }))

  server.registerTool('get_income_statement', {
    title: 'Get income statement',
    description: 'Summarize household income and expenses by category for an inclusive date range, with net income, savings rate, and long-term monthly statistics.',
    inputSchema: z.object({
      start_date: z.string().describe('Inclusive start date in YYYY-MM-DD format.'),
      end_date: z.string().describe('Inclusive end date in YYYY-MM-DD format.'),
    }),
    outputSchema: incomeStatementOutputSchema,
    annotations: toolAnnotations,
  }, async (args) => toolCall('get_income_statement', async () => getIncomeStatement(db, args.start_date, args.end_date)))
}

type DashboardHistory = NonNullable<Awaited<ReturnType<FinanceCompute['reportWithHistory']>>['history']>

async function getIncomeStatement(db: D1Database, startInput: string, endInput: string) {
  const startDate = date(startInput)
  const endDate = date(endInput)
  if (startDate > endDate) throw new InputError('Start date must be on or before end date.')
  const asOfDate = await familyToday(db)
  const [entries, rates, categories, preference] = await Promise.all([
    incomeEntries(db, asOfDate),
    rows<{ from_currency: string; to_currency: string; date: string; rate: string }>(db, 'SELECT * FROM market_rates WHERE date <= ?', asOfDate),
    rows<Category>(db, 'SELECT * FROM categories ORDER BY name COLLATE NOCASE'),
    first<{ currency: string }>(db, 'SELECT currency FROM family_preferences WHERE id=1'),
  ])
  const currency = preference?.currency ?? 'VND'
  const ratesByKey = new Map(rates.map((rate) => [`${rate.from_currency}:${rate.to_currency}:${rate.date}`, rate.rate]))
  const periodTotals: Record<'income' | 'expense', InstanceType<typeof Money>> = { income: new Money(0), expense: new Money(0) }
  const categoryTotals: Record<'income' | 'expense', Map<string, InstanceType<typeof Money>>> = {
    income: new Map(), expense: new Map(),
  }
  const monthly = new Map<string, MonthlyTotals>()
  const incomeMonths = new Set<string>()
  const expenseMonths = new Set<string>()

  for (const entry of entries) {
    if (!['transaction','transfer'].includes(entry.kind) || ['funds_movement','cc_payment','one_time'].includes(entry.transaction_kind) ||
      entry.excluded || !['active','draft'].includes(entry.status)) continue
    const amount = new Money(entry.amount)
    const kind = amount.isNegative() ? 'income' : 'expense'
    const converted = amount.times(ratesByKey.get(`${entry.currency}:${currency}:${entry.date}`) ?? 1).abs()
    const month = monthly.get(entry.date.slice(0, 7)) ?? { income: new Money(0), expense: new Money(0) }
    month[kind] = month[kind].plus(converted)
    monthly.set(entry.date.slice(0, 7), month)
    if (kind === 'income') incomeMonths.add(entry.date.slice(0, 7))
    else expenseMonths.add(entry.date.slice(0, 7))

    if (entry.date < startDate || entry.date > endDate) continue
    periodTotals[kind] = periodTotals[kind].plus(converted)
    const categoryId = entry.category_id ?? '__uncategorized__'
    const previous = categoryTotals[kind].get(categoryId) ?? new Money(0)
    categoryTotals[kind].set(categoryId, previous.plus(converted))
  }

  const incomeTotal = periodTotals.income
  const expenseTotal = periodTotals.expense
  const netIncome = incomeTotal.minus(expenseTotal)
  const monthlyIncomes = [...incomeMonths].map((month) => monthly.get(month)!.income)
  const monthlyExpenses = [...expenseMonths].map((month) => monthly.get(month)!.expense)
  const savingsRate = incomeTotal.isZero() ? new Money(0) : netIncome.div(incomeTotal).times(100)
  return {
    currency, period: { start_date: startDate, end_date: endDate },
    income: { total: formatMoney(incomeTotal, currency), by_category: toCategoryTotals(categories, categoryTotals.income, incomeTotal, currency) },
    expense: { total: formatMoney(expenseTotal, currency), by_category: toCategoryTotals(categories, categoryTotals.expense, expenseTotal, currency) },
    insights: {
      net_income: formatMoney(netIncome, currency), savings_rate: savingsRate.toFixed(0) + '%',
      median_monthly_income: formatMoney(median(monthlyIncomes), currency),
      median_monthly_expenses: formatMoney(median(monthlyExpenses), currency),
      avg_monthly_expenses: formatMoney(average(monthlyExpenses), currency),
    },
  }
}

async function incomeEntries(db: D1Database, endDate: string) {
  const result: IncomeEntry[] = []
  let cursor = ''
  for (;;) {
    const batch = await rows<IncomeEntry>(db, `SELECT e.id,e.date,e.amount,e.currency,e.category_id,e.transfer_id,e.kind,e.transaction_kind,e.excluded,
      a.type AS account_type,a.status FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
      WHERE e.id>? AND e.date<=? AND e.kind IN ('transaction','transfer') ORDER BY e.id LIMIT 1500`, cursor, endDate)
    result.push(...batch)
    if (batch.length < 1500) return result
    cursor = batch[batch.length - 1].id
  }
}

function toCategoryTotals(categories: Category[], totals: Map<string, InstanceType<typeof Money>>, total: InstanceType<typeof Money>, currency: string) {
  const roots = categories.filter((category) => category.parent_id === null).map((category) => {
    const children = categories.filter((item) => item.parent_id === category.id)
    const childTotals = children.map((item) => ({ category: item, total: totals.get(item.id) ?? new Money(0) }))
    const rootTotal = (totals.get(category.id) ?? new Money(0)).plus(childTotals.reduce((sum, item) => sum.plus(item.total), new Money(0)))
    return {
      name: category.name, total: rootTotal,
      percentage_of_total: percent(rootTotal, total),
      subcategory_totals: childTotals.map((item) => ({
        name: item.category.name, total: formatMoney(item.total, currency), percentage_of_total: percent(item.total, total),
      })),
    }
  })
  const uncategorized = totals.get('__uncategorized__') ?? new Money(0)
  roots.push({ name: 'Uncategorized', total: uncategorized, percentage_of_total: percent(uncategorized, total), subcategory_totals: [] })
  return roots.sort((a, b) => b.total.comparedTo(a.total) || a.name.localeCompare(b.name)).map((item) => ({
    name: item.name, total: formatMoney(item.total, currency), percentage_of_total: item.percentage_of_total,
    subcategory_totals: item.subcategory_totals,
  }))
}

function percent(value: InstanceType<typeof Money>, total: InstanceType<typeof Money>) {
  return (total.isZero() ? new Money(0) : value.div(total).times(100)).toFixed(1) + '%'
}

function median(values: InstanceType<typeof Money>[]) {
  if (!values.length) return new Money(0)
  const ordered = [...values].sort((a, b) => a.comparedTo(b))
  const middle = Math.floor(ordered.length / 2)
  return ordered.length % 2 ? ordered[middle] : ordered[middle - 1].plus(ordered[middle]).div(2)
}

function average(values: InstanceType<typeof Money>[]) {
  return values.length ? values.reduce((sum, value) => sum.plus(value), new Money(0)).div(values.length) : new Money(0)
}
