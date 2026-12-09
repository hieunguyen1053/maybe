import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'

import { profileRoutes } from './profiles_controller'
import { preferenceRoutes } from './preferences_controller'
import { hostingRoutes } from './hostings_controller'
import { apiKeyRoutes } from './api_keys_controller'
import { securityRoutes } from './securities_controller'
import { memberRoutes } from './members_controller'
import { avatarRoutes } from './avatars_controller'

export const settingsWeb = new Hono<Environment>()
settingsWeb.route('/',profileRoutes)
settingsWeb.route('/',preferenceRoutes)
settingsWeb.route('/',hostingRoutes)
settingsWeb.route('/',apiKeyRoutes)
settingsWeb.route('/',securityRoutes)
settingsWeb.route('/',memberRoutes)
settingsWeb.route('/',avatarRoutes)
