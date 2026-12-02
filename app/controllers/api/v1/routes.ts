import { Hono } from 'hono'
import { apiAuth } from '../../concerns/authentication'
import type { Environment } from '../../../../config/worker_types'
import { accountsApi } from './accounts_controller'
import { transactionsApi } from './transactions_controller'

export const api = new Hono<Environment>()
api.use('/api/v1/accounts/*',apiAuth)
api.use('/api/v1/transactions/*',apiAuth)
api.use('/api/v1/usage',apiAuth)

api.route('/',accountsApi)
api.route('/',transactionsApi)
api.get('/api/v1/usage',(c)=>{
  const apiKey = c.get('apiKey')
  if (!apiKey) return c.json({authentication_method:'oauth',message:'Detailed usage tracking is available for API key authentication'})
  return c.json({
    api_key:{...apiKey,scopes:[c.get('apiScope')]},
    rate_limit:{tier:'noop',limit:null,current_count:0,remaining:null,reset_in_seconds:0,reset_at:new Date().toISOString()},
  })
})
