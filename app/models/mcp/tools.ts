import type { McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import type { Bindings } from '../../../config/worker_types'
import { first, InputError, rows, sql } from '../application_record'
import type { CreationReceipt } from '../ledger'
import { toolCall } from './finance_tools'

export const id = z.string().trim().min(1).max(2048)
export const name = z.string().trim().min(1).max(240)
export const money = z.string().max(64).regex(/^-?\d+(\.\d+)?$/)
export const day = z.iso.date()
export const currencyCode = z.string().regex(/^[A-Z]{3}$/)
export const requestId = z.string().min(1).max(128).describe('Stable key for retrying this operation.')
export const notes = z.string().max(4096)
export const pageInput = {
  page: z.number().int().min(1).max(999_999).default(1),
  page_size: z.number().int().min(1).max(100).default(50),
}
export type Page = {page:number;page_size:number}

export function pageResult<T>(items:T[],page:Page) {
  const {page_size} = page
  return {items:items.slice(0,page_size),...page,has_more:items.length>page_size}
}

export async function queryPage(db:D1Database,page:Page,query:string,...args:(string|number|null)[]) {
  return pageResult(await rows(db,query+' LIMIT ? OFFSET ?',...args,page.page_size+1,(page.page-1)*page.page_size),page)
}

type Access = 'read'|'create'|'change'
type ToolContext = {env:Bindings;familyId:string;canWrite:boolean}

export function toolRegistry(server:McpServer,{env,familyId,canWrite}:ToolContext) {
  const db = env.DB
  function register<T extends z.ZodObject>(tool:string,description:string,inputSchema:T,access:Access,
    run:(input:z.output<T>)=>Promise<Record<string,unknown>>) {
    if (access!=='read' && !canWrite) return
    server.registerTool(tool,{
      description,inputSchema:inputSchema as z.ZodObject,
      annotations:{readOnlyHint:access==='read',destructiveHint:access==='change',
        idempotentHint:access==='read',openWorldHint:false},
    },(input)=>toolCall(tool,async()=>{
      if (!await first(db,'SELECT id FROM family_preferences WHERE id=1 AND family_id=?',familyId))
        throw new InputError('This household is no longer available.',404)
      return run(input as z.output<T>)
    }))
  }
  async function createOnce(tool:string,input:{request_id:string},action:(receipt:CreationReceipt)=>Promise<unknown>) {
    const encoded = new TextEncoder().encode(JSON.stringify(input,(_key,value:unknown)=>{
      if (!value || typeof value!=='object' || Array.isArray(value)) return value
      return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b)))
    }))
    const fingerprint = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',encoded)),
      (byte)=>byte.toString(16).padStart(2,'0')).join('')
    const keys = [familyId,tool,input.request_id] as const
    const lookup = async()=>{
      const record = await first<{fingerprint:string;result_id:string}>(db,
        'SELECT fingerprint,result_id FROM mcp_requests WHERE family_id=? AND tool=? AND request_id=?',...keys)
      if (record && record.fingerprint!==fingerprint) throw new InputError('Request ID already used with different input.',409)
      return record?.result_id
    }
    const previous = await lookup()
    if (previous!==undefined) return previous
    try {
      await action((result,guard)=>{
        const query=typeof result==='string'?'?':`(${result.query})`
        const values=typeof result==='string'?[result]:result.values
        return sql(db,`INSERT INTO mcp_requests(family_id,tool,request_id,fingerprint,result_id)
          SELECT (SELECT family_id FROM family_preferences WHERE id=1 AND family_id=?),?,?,?,${query} ${guard?`WHERE EXISTS(${guard.query})`:''}`,...keys,fingerprint,...values,...(guard?.values??[]))
      })
    } catch (error) {
      const replay = await lookup()
      if (replay!==undefined) return replay
      throw error
    }
    const result = await lookup()
    if (result===undefined) throw new Error('MCP request receipt is missing')
    return result
  }
  return {db,env,familyId,register,createOnce}
}

export type ToolRegistry = ReturnType<typeof toolRegistry>
