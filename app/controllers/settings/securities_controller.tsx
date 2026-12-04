import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'
import { render } from '../application_controller'
import { SecurityShow } from '../../views/settings/securities/show'

export const securityRoutes = new Hono<Environment>()

securityRoutes.get('/settings/security', (c) => render(c, 'Security', <SecurityShow user={c.get('user')} />))
