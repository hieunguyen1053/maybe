import { Hono } from 'hono'
import { currencyData } from '../../lib/money'
import type { Environment } from '../../config/worker_types'

export const currencies = new Hono<Environment>()
currencies.get('/currencies/:id', (c) => {
  const data=currencyData(c.req.param('id'))
  return c.json({...data,step:1 / 10 ** data.default_precision})
})
