import { Hono } from 'hono'
import { formatMoney } from '../../../../lib/money'
import { first, pagination, rows } from '../../../models/application_record'
import type { Account } from '../../../models/ledger'
import type { Environment } from '../../../../config/worker_types'
import { apiPageParams, apiScalarQuery } from './request_params'

export const accountsApi = new Hono<Environment>()

accountsApi.get('/api/v1/accounts',async(c)=>{
  const {page:requestedPage,perPage} = apiPageParams(apiScalarQuery(c.req.queries()))
  const db = c.env.DB
  const family = c.get('apiFamilyId')
  const source = "FROM visible_accounts WHERE family_id=? AND status IN ('active','draft')"
  const count = (await first<{count:number}>(db,`SELECT COUNT(*) AS count ${source}`,family))?.count ?? 0
  const page = Math.min(requestedPage,pagination(requestedPage,perPage,count).total_pages)
  const accounts = await rows<Pick<Account,'id'|'name'|'currency'|'type'|'classification'|'opening_balance'>>(db,
    `SELECT id,name,currency,type,classification,opening_balance ${source} ORDER BY name,id LIMIT ? OFFSET ?`,family,perPage,(page-1)*perPage)
  const report = accounts.length ? await c.env.COMPUTE.getByName('report').report() : null
  const balances = new Map(report?.accounts.map(({id,balance})=>[id,balance]))
  return c.json({accounts:accounts.map(({id,name,currency,type,classification,opening_balance})=>({
    id,name,currency,classification,account_type:type,balance:formatMoney(balances.get(id)??opening_balance,currency),
  })),pagination:pagination(page,perPage,count)})
})
