import { Hono } from 'hono'
import type { Bindings, Environment } from '../../config/worker_types'
import { signedIn } from './concerns/authentication'

export const ledgerUpdateRoutes = new Hono<Environment>()
const ledgerChannel = 'ledger-updates'

ledgerUpdateRoutes.get('/ledger_updates',signedIn,async(c)=>{
  if (c.req.header('Origin')!==new URL(c.req.url).origin) return c.text('Invalid request origin.',403)
  if (c.req.header('Upgrade')?.toLowerCase()!=='websocket') return c.text('WebSocket upgrade required.',426)
  const response = await c.env.COMPUTE.getByName(ledgerChannel).fetch(new Request(c.req.url,{
    headers:{Upgrade:'websocket','X-IFinance-Session':c.get('sessionDigest')},
  }))
  return new Response(response.body,{status:response.status,headers:response.headers,webSocket:response.webSocket??undefined})
})

export function publishLedgerUpdate(env: Bindings) {
  return env.COMPUTE.getByName(ledgerChannel).publishLedgerRevision().catch(()=>{
    console.warn('Ledger update notification failed')
  })
}
