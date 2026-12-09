import { Hono } from 'hono'
import { raw } from 'hono/html'
import type { Environment } from '../../../config/worker_types'
import { rows, sql } from '../../models/application_record'
import { AuthorizedApplicationsIndex, type AuthorizedOAuthApplication } from '../../views/doorkeeper/authorized_applications/index'
import { OAuthLayout } from '../../views/layouts/doorkeeper/application'
import { form, impersonationBanner, redirect } from '../application_controller'

export const authorizedApplicationRoutes = new Hono<Environment>()
const path = '/oauth/authorized_applications'

type Application = AuthorizedOAuthApplication & {
  updated_at:number|null; owner_id:string; client_kind:'user'|'mobile'; confidential:number; redirect_uri:string; scope:string
}

authorizedApplicationRoutes.get(path,async(c)=>{
  const user = c.get('trueUser')??c.get('user')
  const applications = await rows<Application>(c.env.DB,`SELECT c.id,c.name,c.created_at,c.updated_at,c.owner_id,c.client_kind,
    c.confidential,c.redirect_uri,COALESCE(c.scopes,c.scope) AS scope FROM oauth_clients c
    WHERE EXISTS(SELECT 1 FROM oauth_tokens t WHERE t.client_id=c.id AND t.user_id=? AND t.client_credentials=0)
    ORDER BY c.created_at NULLS LAST,c.id`,user.id)
  c.header('Vary','Accept')
  if (c.req.header('Accept')?.includes('application/json')) {
    const timestamp = (value:number|null)=>value===null?null:new Date(value*1000).toISOString()
    return c.json(applications.map((application)=>{
      const basic = {id:application.id,name:application.name,created_at:timestamp(application.created_at)}
      if (application.client_kind==='user'&&application.owner_id===user.id)
        return {...basic,uid:application.id,redirect_uri:application.redirect_uri,scopes:application.scope,
          confidential:Boolean(application.confidential),updated_at:timestamp(application.updated_at),owner_id:user.id,owner_type:'User'}
      return application.confidential?basic:{...basic,uid:application.id}
    }))
  }
  return c.html(<>{raw('<!doctype html>')}<OAuthLayout title="Your authorized applications" user={user}
    notice={c.req.query('notice')?.slice(0,180)} nonce={c.get('secureHeadersNonce')} topBanner={impersonationBanner(c)}>
    <AuthorizedApplicationsIndex applications={applications} />
  </OAuthLayout></>)
})

authorizedApplicationRoutes.on(['DELETE','POST'],path+'/:id',async(c)=>{
  if (c.req.method==='POST'&&(await form(c))._method!=='delete') return c.notFound()
  const db = c.env.DB
  const user = (c.get('trueUser')??c.get('user')).id
  const app = c.req.param('id')
  if (!app) return c.notFound()
  await db.batch([
    sql(db,'DELETE FROM oauth_codes WHERE user_id=? AND client_id=?',user,app),
    sql(db,'DELETE FROM oauth_tokens WHERE user_id=? AND client_id=? AND client_credentials=0',user,app),
  ])
  c.header('Vary','Accept')
  if (c.req.header('Accept')?.includes('application/json')) return c.body(null,204)
  return redirect(c,path,'Application revoked.')
})
