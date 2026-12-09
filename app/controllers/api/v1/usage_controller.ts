import { Hono } from 'hono'
import type { Environment } from '../../../../config/worker_types'

export const usageApi = new Hono<Environment>()

usageApi.get('/api/v1/usage', (c) => {
  const apiKey = c.get('apiKey')
  if (!apiKey) return c.json({
    authentication_method: 'oauth',
    message: 'Detailed usage tracking is available for API key authentication',
  })
  return c.json({
    api_key: { ...apiKey, scopes: [c.get('apiScope')] },
    rate_limit: { tier: 'noop', limit: null, current_count: 0, remaining: null, reset_in_seconds: 0, reset_at: new Date().toISOString() },
  })
})
