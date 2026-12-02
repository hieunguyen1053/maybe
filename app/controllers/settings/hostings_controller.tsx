import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'
import { enqueueHouseholdMaintenance } from '../../jobs/application_job'
import { HostingShow } from '../../views/settings/hostings/show'
import { redirect, redirectAlert, render } from '../application_controller'

export const hostingRoutes = new Hono<Environment>()

hostingRoutes.get('/settings/hosting',(c)=>render(c,'Self-Hosting',<HostingShow owner={c.get('user').role==='owner'} />))
hostingRoutes.delete('/settings/hosting/clear_cache',async(c)=>{
  if (c.get('user').role!=='owner') return redirectAlert(c,'/settings/hosting','You are not authorized to perform this action')
  await enqueueHouseholdMaintenance(c.env,'data_cache_clear')
  return redirect(c,'/settings/hosting','Data cache is being rebuilt.')
})
