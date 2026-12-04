import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { CashflowSankey, DashboardView } from '../views/pages/dashboard'
import { Changelog } from '../views/pages/changelog'
import { Feedback } from '../views/pages/feedback'
import { periodKey, periodStart } from '../models/period'
import { familyToday, first } from '../models/application_record'
import { incomeStatementForPeriod } from '../models/income_statement'
import { cashflowSankey } from '../models/income_statement/cashflow_sankey'
import { latestReleaseNotes, unavailableReleaseNotes } from '../models/provider/github'
import { render, syncVisibility } from './application_controller'

export const pages = new Hono<Environment>()
pages.get('/changelog',async(c)=>{
  const notes=await latestReleaseNotes(new URL(c.req.url).origin)
  return render(c,"What's new",<Changelog notes={notes??unavailableReleaseNotes(await familyToday(c.env.DB))} unavailable={notes===null} />)
})
pages.get('/feedback',(c)=>render(c,'Feedback',<Feedback />))

pages.get('/', async (c) => {
  const user = c.get('user')
  const period = periodKey(c.req.query('period') ?? user.default_period)
  const cashflowPeriod = periodKey(c.req.query('cashflow_period'))
  const cashflow = familyToday(c.env.DB).then((day)=>incomeStatementForPeriod(c.env.DB,periodStart(day,cashflowPeriod),day)).then(cashflowSankey)
  if (c.req.header('turbo-frame') === 'cashflow_sankey_section')
    return c.html(<CashflowSankey period={cashflowPeriod} graph={await cashflow} locale={user.family_locale} />)
  const [report,sankey,anyAccount,syncs] = await Promise.all([
    c.env.COMPUTE.getByName('report').dashboard(period, cashflowPeriod),
    cashflow,
    first(c.env.DB,`SELECT a.id FROM accounts a LEFT JOIN imports i ON i.id=a.import_id
      WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)
        AND (a.import_id IS NULL OR i.status='complete' OR (i.status='failed' AND i.failure_kind='revert')) LIMIT 1`),
    syncVisibility(c),
  ])
  return render(c, 'Dashboard', <DashboardView report={report} firstName={user.first_name??''} period={period}
    cashflowPeriod={cashflowPeriod} cashflow={sankey} hasAccounts={Boolean(anyAccount)} locale={user.family_locale}
    syncing={report.accounts.some(({id})=>syncs.accountIds.has(id))} />)
})
