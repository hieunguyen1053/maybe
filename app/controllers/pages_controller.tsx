import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { CashflowSankey, DashboardView } from '../views/pages/dashboard'
import { periodKey } from '../models/period'
import { first, rows } from '../models/application_record'
import { cashflowTotals } from '../models/income_statement/totals'
import { cashflowSankey, type CashflowCategory } from '../models/income_statement/cashflow_sankey'
import { render } from './application_controller'

export const pages = new Hono<Environment>()
pages.get('/', async (c) => {
  const user = c.get('user')
  const period = periodKey(c.req.query('period') ?? user.default_period)
  const cashflowPeriod = periodKey(c.req.query('cashflow_period'))
  const cashflow = Promise.all([
    cashflowTotals(c.env.DB, cashflowPeriod),
    rows<CashflowCategory>(c.env.DB, 'SELECT id,name,color,parent_id FROM categories WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY name'),
  ]).then(([totals, categories]) => cashflowSankey(totals, categories))
  if (c.req.header('turbo-frame') === 'cashflow_sankey_section') return c.html(<CashflowSankey period={cashflowPeriod} data={await cashflow} />)
  const [report, sankey, anyAccount] = await Promise.all([
    c.env.COMPUTE.getByName('report').dashboard(period, cashflowPeriod),
    cashflow,
    first(c.env.DB, 'SELECT id FROM accounts WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1) LIMIT 1'),
  ])
  return render(c, 'Dashboard', <DashboardView report={report} firstName={user.first_name??''} period={period}
    cashflowPeriod={cashflowPeriod} cashflow={sankey} hasAccounts={Boolean(anyAccount)} />)
})
