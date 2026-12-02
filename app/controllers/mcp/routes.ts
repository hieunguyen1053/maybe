import { McpServer, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import { Hono } from 'hono'
import { apiKeyAuth } from '../concerns/authentication'
import { registerFinanceTools } from '../../models/mcp/finance_tools'
import type { Environment } from '../../../config/worker_types'

export const mcp = new Hono<Environment>()

mcp.use('/mcp', apiKeyAuth)
mcp.all('/mcp', async (c) => {
  const server = new McpServer({ name: 'iFinance', version: '0.1.0' })
  registerFinanceTools(server,c.env.DB,c.env.COMPUTE.getByName('report'),c.get('apiFamilyId'))
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  return transport.handleRequest(c.req.raw)
})
