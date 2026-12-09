import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { TurboFrame } from '../components/DS/buttonish'
import { accountables } from '../models/account/accountable'
import { InputError, rows } from '../models/application_record'
import { chartSeries } from '../views/pages/dashboard'
import { Sparkline } from '../views/shared/_sparkline'
import { cachedSparkline } from './concerns/sparkline_cache'

export const accountableSparklineRoutes = new Hono<Environment>()

accountableSparklineRoutes.get('/accountable_sparklines/:type', (c)=>{
  const name = c.req.param('type').replace(/([a-z])([A-Z])/g,'$1_$2').toLowerCase()
  const accountable = accountables.find(({type,path})=>type===name||path===name)
  if (!accountable) throw new InputError('Account type not found.',404)
  const { type, classification } = accountable
  const favorableDirection = classification==='liability'?'down':'up'
  return cachedSparkline(c,`group:${type}`,async({currency,family_id,locale})=>{
    const accounts = await rows<{id:string}>(c.env.DB,`SELECT id FROM visible_accounts
      WHERE type=? AND status IN ('active','draft') AND family_id=?`,type,family_id)
    if (!accounts.length) return <TurboFrame id={`${type}_sparkline`} />
    const points = await c.env.COMPUTE.getByName('report').accountGroupTrend(accounts.map(({id})=>id),{currency,favorableDirection})
    return <Sparkline id={`${type}_sparkline`} chartId={`sparkline_chart_${type}`} series={chartSeries(points,currency,favorableDirection,locale)} group />
  })
})
