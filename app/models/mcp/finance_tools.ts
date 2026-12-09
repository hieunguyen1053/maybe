import { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import { familyToday, InputError, date, first } from '../application_record'
import { queryEntries } from '../ledger'
import { incomeStatementForPeriod, type CategoryPeriodTotal } from '../income_statement'
import { familyIncomeStats } from '../income_statement/family_stats'
import type { IncomeAmount } from '../income_statement/totals'
import { accountableTypeNames } from '../account/accountable'
import type { FinanceCompute } from '../../services/finance_compute'
import { periodStart } from '../period'
import { formatMoney, Money } from '../../../lib/money'

const toolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const timeSeriesSchema = z.object({
  start_date: z.string(), end_date: z.string(), interval: z.string(), values: z.array(z.string()),
})
const transactionOutputSchema = z.object({
  transactions: z.array(z.object({
    id: z.string(), name: z.string(), account_id: z.string(),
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
    id: z.string(), name: z.string(), balance: z.string(), currency: z.string(), balance_formatted: z.string(),
    classification: z.enum(['asset', 'liability']), type: z.string(), start_date: z.string(),
    status: z.enum(['active','draft','disabled','pending_deletion']), historical_balances: timeSeriesSchema,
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
function structured<T extends ToolResult>(value: T) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent: value }
}

export async function toolCall<T extends ToolResult>(name: string, action: () => Promise<T>) {
  try {
    return structured(await action())
  } catch (error) {
    if (error instanceof Error && error.message.includes('malformed JSON'))
      error=new InputError('The selected records changed. Refresh them and try again.',409)
    if (!(error instanceof InputError)) console.error('MCP tool failed', { tool: name, error: error instanceof Error ? error.name : 'UnknownError' })
    return {
      isError: true,
      content: [{ type: 'text' as const, text: error instanceof InputError ? error.message : 'Unable to complete this financial data request.' }],
    }
  }
}

export function registerFinanceTools(server:McpServer,db:D1Database,compute:DurableObjectStub<FinanceCompute>,familyId:string) {
  const familyLocale=async()=>((await first<{locale:string}>(db,'SELECT locale FROM family_preferences WHERE id=1 AND family_id=?',familyId))?.locale??'en')
  const householdCall = <T extends ToolResult>(name:string,action:()=>Promise<T>)=>toolCall(name,async()=>{
    const value = await action()
    if (!await first(db,'SELECT id FROM family_preferences WHERE id=1 AND family_id=?',familyId))
      throw new InputError('This household is no longer available.',404)
    return value
  })
  server.registerTool('list_transactions', {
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
  }, async (args) => householdCall('list_transactions', async () => {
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
    const [results,locale] = await Promise.all([queryEntries(db, query, {
      accounts: args.accounts ?? [], categories: args.categories ?? [],
      merchants: args.merchants ?? [], tags: args.tags ?? [],
    }, false, { web:true,railsTagSummary:true,order:args.order,familyId }),familyLocale()])
    return {
      transactions: results.entries.map((entry) => {
        const amountValue = new Money(entry.amount).abs()
        const tags = JSON.parse(entry.tags_json) as { name: string }[]
        return {
          id: entry.transaction_id ?? entry.id, name: entry.name, account_id: entry.account_id,
          date: entry.date, amount: amountValue.toFixed(), currency: entry.currency,
          formatted_amount: formatMoney(amountValue, entry.currency,{locale}),
          classification: new Money(entry.amount).isNegative() ? 'income' as const : 'expense' as const,
          account: entry.account_name, category: entry.category_name, merchant: entry.merchant_name,
          tags: tags.map((tag) => tag.name), is_transfer: ['funds_movement','cc_payment','loan_payment'].includes(entry.transaction_kind),
        }
      }),
      total_results: results.pagination.total_count, page: results.pagination.page, page_size: 50,
      total_pages: results.pagination.total_pages,
      total_income: formatMoney(results.totals.income, results.totals.currency,{locale}),
      total_expenses: formatMoney(results.totals.expenses, results.totals.currency,{locale}),
    }
  }))

  server.registerTool('get_accounts', {
    title: 'Get accounts',
    description: 'List household accounts with current balances and monthly balance history for up to five years.',
    inputSchema: z.object({}), outputSchema: accountsOutputSchema, annotations: toolAnnotations,
  }, async () => householdCall('get_accounts', async () => {
    const [{asOfDate,accounts,histories},locale] = await Promise.all([compute.accountMonthlyHistories(),familyLocale()])
    return {
      as_of_date: asOfDate,
      accounts: accounts.map((account) => {
        const history = histories[account.id]
        return {
          id: account.id, name: account.name, balance: account.balance, currency: account.currency,
          balance_formatted: formatMoney(account.balance, account.currency,{locale}), classification: account.classification,
          type:accountableTypeNames[account.type],start_date:history.startDate,status:account.status,
          historical_balances: {
            start_date:history.historyStart,end_date:asOfDate,interval:'1 month',
            values:history.values.map((balance)=>formatMoney(balance,account.currency,{locale})),
          },
        }
      }),
    }
  }))

  server.registerTool('get_balance_sheet', {
    title: 'Get balance sheet',
    description: 'Get current household net worth, assets, liabilities, five-year monthly history, and debt-to-asset ratio.',
    inputSchema: z.object({}), outputSchema: balanceSheetOutputSchema, annotations: toolAnnotations,
  }, async () => householdCall('get_balance_sheet', async () => {
    const [asOfDate,locale] = await Promise.all([familyToday(db),familyLocale()])
    const fiveYearsAgo = periodStart(asOfDate, 'last_5_years')
    const oldest = await first<{date:string|null}>(db,`SELECT MIN(e.date) AS date FROM entries e
      JOIN accounts a ON a.id=e.account_id LEFT JOIN imports i ON i.id=e.import_id
      LEFT JOIN imports ai ON ai.id=a.import_id
      WHERE a.family_id=? AND (e.import_id IS NULL OR i.status='complete' OR (i.status='failed' AND i.failure_kind='revert'))
      AND (a.import_id IS NULL OR ai.status='complete' OR (ai.status='failed' AND ai.failure_kind='revert'))`,familyId)
    const firstDate = oldest?.date??asOfDate
    const oldestDate = firstDate>asOfDate?asOfDate:firstDate>fiveYearsAgo?firstDate:fiveYearsAgo
    const report = await compute.reportWithHistory(oldestDate,asOfDate)
    const { currency } = report
    const points = oldestDate<asOfDate?(report.history??[]):[]
    const visibleAccounts=report.accounts.filter((account)=>account.status==='active'||account.status==='draft')
    const series = (key:'net'|'assets'|'liabilities',classification?:'asset'|'liability') => ({
      start_date:oldestDate,end_date:asOfDate,interval:'1 month',
      values:visibleAccounts.some((account)=>!classification||account.classification===classification)
        ? points.map((point)=>formatMoney(point[key],currency,{locale})):[],
    })
    const assetTotal=new Money(report.assets),liabilityTotal=new Money(report.liabilities)
    const ratio=assetTotal.isZero()
      ? (liabilityTotal.isZero()?'0%':liabilityTotal.isNegative()?'-Inf%':'Inf%')
      : liabilityTotal.div(assetTotal).times(100).toFixed(0)+'%'
    return {
      as_of_date: asOfDate, oldest_account_start_date: oldest?.date ?? asOfDate, currency,
      net_worth: { current: formatMoney(report.net, currency,{locale}), monthly_history: series('net') },
      assets: { current: formatMoney(report.assets, currency,{locale}), monthly_history: series('assets','asset') },
      liabilities: { current: formatMoney(report.liabilities, currency,{locale}), monthly_history: series('liabilities','liability') },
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
  }, async (args) => householdCall('get_income_statement', async () => getIncomeStatement(db,args.start_date,args.end_date,await familyLocale())))
}

async function getIncomeStatement(db:D1Database,startInput:string,endInput:string,locale:string) {
  const startDate = date(startInput)
  const endDate = date(endInput)
  if (startDate>endDate) throw new InputError('Start date must be on or before end date.')
  const [{currency,income,expenses},stats] = await Promise.all([
    incomeStatementForPeriod(db,startDate,endDate),familyIncomeStats(db),
  ])
  const netIncome = income.total.minus(expenses.total)
  const savingsRate = income.total.isZero()?new Money(0):netIncome.div(income.total).times(100)
  return {
    currency,period:{start_date:startDate,end_date:endDate},
    income:{total:formatMoney(income.total,currency,{locale}),by_category:toCategoryTotals(income.categories,income.total,currency,locale)},
    expense:{total:formatMoney(expenses.total,currency,{locale}),by_category:toCategoryTotals(expenses.categories,expenses.total,currency,locale)},
    insights:{
      net_income:formatMoney(netIncome,currency,{locale}),savings_rate:railsPercentage(savingsRate),
      median_monthly_income:formatMoney(stats.income?.median??'0',currency,{locale}),
      median_monthly_expenses:formatMoney(stats.expense?.median??'0',currency,{locale}),
      avg_monthly_expenses:formatMoney(stats.expense?.average??'0',currency,{locale}),
    },
  }
}

function railsPercentage(value:InstanceType<typeof Money>) {
  const [whole,fraction='']=value.toDecimalPlaces(2).toFixed(2).split('.')
  const decimals=fraction.replace(/0+$/,'')
  return `${decimals?whole+'.'+decimals:whole}%`
}

function toCategoryTotals(categories:CategoryPeriodTotal[],total:IncomeAmount,currency:string,locale:string) {
  function formatted({name,amount}:CategoryPeriodTotal) {
    const weight = total.isZero()?new Money(0):amount.div(total).times(100)
    return {name,total:formatMoney(amount,currency,{locale}),percentage_of_total:weight.toFixed(1)+'%'}
  }
  return categories.toSorted((a,b)=>b.amount.comparedTo(a.amount)||a.name.localeCompare(b.name)).map((category)=>({
    ...formatted(category),subcategory_totals:category.children.map(formatted),
  }))
}
