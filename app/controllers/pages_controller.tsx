import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { CashflowSankey, DashboardView } from '../views/pages/dashboard'
import { periodKey } from '../models/period'
import { rows } from '../models/application_record'
import type { Category } from '../models/ledger'
import type { Dashboard } from '../services/finance_compute'
import { Money } from '../../lib/money'
import { render } from './application_controller'

export const pages = new Hono<Environment>()
pages.get('/', async (c) => {
  const user = c.get('user')
  const period = periodKey(c.req.query('period') ?? user.default_period)
  const cashflowPeriod = periodKey(c.req.query('cashflow_period'))
  const [report, categories] = await Promise.all([
    c.env.COMPUTE.getByName('report').dashboard(period, cashflowPeriod),
    rows<Category>(c.env.DB, 'SELECT * FROM categories ORDER BY name'),
  ])
  const cashflow = sankeyData(report, categories)
  if (c.req.header('turbo-frame') === 'cashflow_sankey_section') return c.html(<CashflowSankey period={cashflowPeriod} data={cashflow} />)
  return render(c, 'Dashboard', <DashboardView report={report} firstName={user.name.split(' ')[0]} period={period}
    cashflowPeriod={cashflowPeriod} cashflow={cashflow} />)
})

function sankeyData(report: Dashboard, categories: Category[]) {
  const success = 'var(--color-success)'
  const nodes = [{ name: 'Cash Flow', value: Number(report.income), percentage: 0, color: success }]
  const links: { source: number; target: number; value: number; percentage: number; color: string }[] = []
  const labelById = new Map(categories.map((item) => [item.id, item]))
  function group(values: Record<string, string>) {
    const totals = new Map<string, InstanceType<typeof Money>>()
    for (const [id, amount] of Object.entries(values)) {
      const label = labelById.get(id)
      const key = label?.parent_id ?? id
      totals.set(key, (totals.get(key) ?? new Money(0)).plus(amount))
    }
    return totals
  }
  function add(name: string, amount: InstanceType<typeof Money>, total: string, color: string, type: 'income' | 'expense') {
    if (!amount.gt(0)) return
    const value = amount.toDecimalPlaces(2).toNumber()
    const base = new Money(total)
    const percentage = base.isZero() ? 0 : amount.div(base).times(100).toDecimalPlaces(1).toNumber()
    const id = nodes.length
    nodes.push({ name, value, percentage, color })
    links.push({ source: type === 'income' ? id : 0, target: type === 'income' ? 0 : id, value, percentage, color })
  }
  for (const direction of ['income', 'expense'] as const) {
    for (const [id, amount] of group(direction === 'income' ? report.earned : report.spent)) {
      const label = labelById.get(id)
      add(label?.name ?? 'Uncategorized', amount, direction === 'income' ? report.income : report.expenses,
        label?.color ?? 'var(--color-gray-400)', direction)
    }
  }
  const surplus = new Money(report.income).minus(report.expenses)
  if (surplus.gt(0)) add('Surplus', surplus, report.income, success, 'expense')
  if (surplus.lt(0)) add('Deficit', surplus.abs(), report.expenses, 'var(--color-destructive)', 'income')
  return { nodes, links }
}
