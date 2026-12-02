import { Hono } from 'hono'
import { raw } from 'hono/html'
import type { Environment } from '../../../config/worker_types'
import { InputError } from '../../models/application_record'
import { AuthorizationCode } from '../../views/doorkeeper/authorizations/show'
import { Heading, Panel } from '../../views/layouts/application'
import { form, render, stringForm, type AppContext } from '../application_controller'
import { authorizeClient, issueCode } from '../concerns/authentication'

export const authorizationRoutes = new Hono<Environment>()

function oauthReturnPage(c:AppContext,uri:string,values:Record<string,string|undefined>) {
  const responseMode=values.response_mode||'query'
  const responseValues=Object.fromEntries(Object.entries(values).filter(([key])=>key!=='response_mode'))
  if (uri==='urn:ietf:wg:oauth:2.0:oob') {
    if (values.error) return c.json({error:values.error,
      error_description:'The resource owner or authorization server denied the request.',state:values.state||undefined},400)
    return c.redirect('/oauth/authorize/native?'+new URLSearchParams({code:values.code??''}),302)
  }
  if(responseMode==='form_post') {
    if(!/^https?:/.test(uri)) throw new InputError('Form post response mode requires an HTTP callback URI.')
    return render(c,'Redirecting to application',<div class="mx-auto flex min-h-[70vh] max-w-lg flex-col items-center justify-center space-y-5 text-center">
      <h1 class="text-2xl font-medium">Redirecting you back to the application…</h1>
      <form method="post" action={uri} data-turbo="false" data-controller="oauth-form-post">
        {Object.entries(responseValues).filter(([,value])=>value!==undefined).map(([key,value])=><input type="hidden" name={key} value={value} />)}
        <button class="button-secondary">Continue</button>
      </form>
    </div>,200,{sidebar:false})
  }
  const target=new URL(uri)
  if(responseMode==='fragment') {
    const fragment=new URLSearchParams()
    for(const [key,value] of Object.entries(responseValues)) if(value!==undefined) fragment.set(key,value)
    target.hash=fragment.toString()
    return c.redirect(target.toString(),303)
  }
  for(const [key,value] of Object.entries(responseValues)) if(value!==undefined) target.searchParams.set(key,value)
  return c.redirect(target.toString(),303)
}

authorizationRoutes.get('/oauth/authorize/native',(c)=>{
  return c.html(<>{raw('<!doctype html>')}<AuthorizationCode user={c.get('user')} code={c.req.query('code')}
    nonce={c.get('secureHeadersNonce')} /></>)
})

authorizationRoutes.get('/oauth/authorize', async (c) => {
  const data = c.req.query()
  const client = await authorizeClient(c, data)
  const fields = ['client_id','redirect_uri','response_type','response_mode','scope','state','code_challenge_method','code_challenge','display']
  return render(c, 'Authorize application', <><Heading title="Authorize application" />
    <Panel>
      <p class="mb-4 text-sm">{client.name} requests {data.scope === 'read_write' ? 'read and write' : 'read-only'} access to your family data.</p>
      <form method="post" action="/oauth/authorize" class="flex gap-2">
        {fields.map((key) => <input type="hidden" name={key} value={data[key] ?? (key === 'scope' ? 'read' : '')} />)}
        <button class="button" name="approval" value="allow">Allow</button>
      </form>
      <form method="post" action="/oauth/authorize" class="mt-2">
        {fields.map((key) => <input type="hidden" name={key} value={data[key] ?? (key === 'scope' ? 'read' : '')} />)}
        <input type="hidden" name="_method" value="delete" />
        <button class="button-secondary">Deny</button>
      </form>
    </Panel>
  </>)
})
authorizationRoutes.on(['POST','DELETE'],'/oauth/authorize', async (c) => {
  const data = stringForm(await form(c))
  const client = await authorizeClient(c, data)
  if (c.req.method!=='DELETE'&&data._method!=='delete'&&data.approval==='allow') {
    const code=await issueCode(c,client,data)
    return oauthReturnPage(c,data.redirect_uri,{code,state:data.state,response_mode:data.response_mode})
  }
  return oauthReturnPage(c,data.redirect_uri,{error:'access_denied',state:data.state,response_mode:data.response_mode})
})
