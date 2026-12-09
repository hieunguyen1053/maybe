import { McpServer, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import { Hono } from 'hono'
import { apiKeyAuth, scopeParts } from '../concerns/authentication'
import { registerFinanceTools } from '../../models/mcp/finance_tools'
import { toolRegistry } from '../../models/mcp/tools'
import { registerAccounts } from '../../models/mcp/accounts'
import { registerBudgets } from '../../models/mcp/budgets'
import { registerInvestments } from '../../models/mcp/investments'
import { registerLabels } from '../../models/mcp/labels'
import { registerRules } from '../../models/mcp/rules'
import { registerTransactions } from '../../models/mcp/transactions'
import { registerTransfers } from '../../models/mcp/transfers'
import type { Environment } from '../../../config/worker_types'

export const mcp = new Hono<Environment>()

mcp.use('/mcp', apiKeyAuth)
mcp.all('/mcp', async (c) => {
  const server = new McpServer({ name: 'iFinance', version: '0.1.0' })
  registerFinanceTools(server,c.env.DB,c.env.COMPUTE.getByName('report'),c.get('apiFamilyId'))
  const tools = toolRegistry(server,{env:c.env,familyId:c.get('apiFamilyId'),
    canWrite:scopeParts(c.get('apiScope')).includes('read_write')})
  registerTransactions(tools)
  registerTransfers(tools)
  registerAccounts(tools)
  registerBudgets(tools)
  registerLabels(tools)
  registerInvestments(tools)
  registerRules(tools)
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  return transport.handleRequest(c.req.raw)
})
