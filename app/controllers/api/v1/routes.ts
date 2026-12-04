import { Hono } from 'hono'
import { apiAuth } from './base_controller'
import type { Environment } from '../../../../config/worker_types'
import { accountsApi } from './accounts_controller'
import { transactionsApi } from './transactions_controller'
import { authApi } from './auth_controller'
import { usageApi } from './usage_controller'

export const api = new Hono<Environment>()
api.use('/api/v1/accounts/*',apiAuth)
api.use('/api/v1/transactions/*',apiAuth)
api.use('/api/v1/usage',apiAuth)

api.route('/',accountsApi)
api.route('/',transactionsApi)
api.route('/',authApi)
api.route('/',usageApi)
