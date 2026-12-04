import { Hono } from 'hono'
import { raw } from 'hono/html'
import type { Environment } from '../../../config/worker_types'
import { InputError } from '../../models/application_record'
import { AuthorizationCode } from '../../views/doorkeeper/authorizations/show'
import { AuthorizationError } from '../../views/doorkeeper/authorizations/error'
import { OAuthLayout } from '../../views/layouts/doorkeeper/application'
import { Icon } from '../../components/DS/buttonish'
import { form, impersonationBanner, stringForm, type AppContext } from '../application_controller'
import { authorizeClient, issueCode, OAuthAuthorizationError } from '../concerns/authentication'

export const authorizationRoutes = new Hono<Environment>()
const authorizationDeniedDescription='The resource owner or authorization server denied the request.'

function authorizationError(c:AppContext,error:unknown) {
  if(!(error instanceof OAuthAuthorizationError)) throw error
  return c.html(<>{raw('<!doctype html>')}<AuthorizationError user={c.get('trueUser')??c.get('user')} description={error.message}
    nonce={c.get('secureHeadersNonce')} topBanner={impersonationBanner(c)} /></>,error.status)
}

function oauthReturnPage(c:AppContext,uri:string,values:Record<string,string|undefined>,display?:string) {
  const responseMode=values.response_mode||'query'
  const responseValues=Object.fromEntries(Object.entries(values).filter(([key,value])=>key!=='response_mode'&&Boolean(value?.trim())))
  if (uri==='urn:ietf:wg:oauth:2.0:oob') {
    if (values.error) return c.json({error:values.error,
      error_description:authorizationDeniedDescription,state:values.state?.trim()?values.state:undefined},400)
    return c.redirect('/oauth/authorize/native?'+new URLSearchParams({code:values.code??''}),302)
  }
  if(responseMode==='form_post') {
    if(!uri.startsWith('//')&&!/^https?:/i.test(uri)) throw new InputError('Form post response mode requires an HTTP callback URI.')
    const mobile=uri.startsWith('maybeapp://')||display==='mobile'
    c.header('Cache-Control','no-store')
    return c.html(<>{raw('<!doctype html>')}<OAuthLayout title="Submit this form" user={c.get('trueUser')??c.get('user')}
      nonce={c.get('secureHeadersNonce')} topBanner={impersonationBanner(c)}>
      <div class="mx-auto flex min-h-[70vh] max-w-lg flex-col items-center justify-center space-y-5 text-center">
        <h1 class="text-2xl font-medium">Redirecting you back to the application…</h1>
        <form method="post" action={uri} data-turbo={mobile?'false':'true'} data-controller="oauth-form-post">
          {Object.entries(responseValues).filter(([,value])=>value!==undefined).map(([key,value])=><input type="hidden" name={key} value={value} />)}
          <button class="button-secondary">Continue</button>
        </form>
      </div>
    </OAuthLayout></>,200)
  }
  const target=new URL(uri,c.req.url)
  if(responseMode==='fragment') {
    const fragment=new URLSearchParams()
    for(const [key,value] of Object.entries(responseValues)) if(value!==undefined) fragment.set(key,value)
    target.hash=fragment.toString()
    return c.redirect(target.toString(),302)
  }
  for(const [key,value] of Object.entries(responseValues)) if(value!==undefined) target.searchParams.set(key,value)
  return c.redirect(target.toString(),302)
}

authorizationRoutes.get('/oauth/authorize/native',(c)=>{
  return c.html(<>{raw('<!doctype html>')}<AuthorizationCode user={c.get('trueUser')??c.get('user')} code={c.req.query('code')}
    nonce={c.get('secureHeadersNonce')} topBanner={impersonationBanner(c)} /></>)
})

authorizationRoutes.get('/oauth/authorize', async (c) => {
  const data = c.req.query()
  let client:Awaited<ReturnType<typeof authorizeClient>>
  try { client=await authorizeClient(c,data) } catch(error) { return authorizationError(c,error) }
  const fields = ['client_id','redirect_uri','response_type','response_mode','scope','state','code_challenge_method','code_challenge','display']
  const requestedScopes=client.authorizationScope.split(' ').filter(Boolean)
  const mobile=Boolean(data.redirect_uri?.startsWith('maybeapp://')||data.display==='mobile')
  const hiddenFields:Record<string,string>={
    client_id:client.id,redirect_uri:data.redirect_uri??'',response_type:data.response_type??'',response_mode:client.authorizationResponseMode,
    scope:client.authorizationScope,state:data.state??'',code_challenge_method:data.code_challenge_method??'',code_challenge:data.code_challenge??'',
  }
  c.header('Cache-Control','no-store')
  return c.html(<>{raw('<!doctype html>')}<OAuthLayout title="Authorization required" user={c.get('trueUser')??c.get('user')}
    nonce={c.get('secureHeadersNonce')} topBanner={impersonationBanner(c)}
    headContent={mobile&&<meta name="turbo-visit-control" content="reload" />}>
    <div class="bg-container rounded-xl p-6 space-y-6">
      <div class="space-y-2 text-center"><p class="text-sm text-secondary">Authorize <span class="font-medium text-primary">{client.name}</span> to use your account?</p></div>
      {requestedScopes.length>0&&<div class="bg-surface-inset rounded-lg p-4 space-y-3">
        <p class="text-sm font-medium text-primary">This application will be able to:</p>
        <ul class="space-y-2">{requestedScopes.map((scope)=><li class="flex items-start gap-2 text-sm text-secondary">
          <Icon name="check" size="sm" color="current" /><span>{scope==='read'?'Read-only access':scope==='read_write'?'Read and write access':scope}</span>
        </li>)}</ul>
      </div>}
      <div class="space-y-3">
        <form method="post" action="/oauth/authorize" class="w-full" data-turbo={mobile?'false':'true'}>
          {fields.filter((key)=>key!=='display').map((key)=><input type="hidden" name={key} value={key==='scope'?hiddenFields.scope:hiddenFields[key]??''} />)}
          {Boolean(data.display?.trim())&&<input type="hidden" name="display" value={data.display} />}
          <button class="button w-full" name="approval" value="allow">Authorize</button>
        </form>
        <form method="post" action="/oauth/authorize" class="w-full" data-turbo={mobile?'false':'true'}>
          {fields.filter((key)=>key!=='display').map((key)=><input type="hidden" name={key} value={key==='scope'?hiddenFields.scope:hiddenFields[key]??''} />)}
          {Boolean(data.display?.trim())&&<input type="hidden" name="display" value={data.display} />}
          <input type="hidden" name="_method" value="delete" />
          <button class="button-secondary w-full">Deny</button>
        </form>
      </div>
      <p class="text-xs text-tertiary text-center">By authorizing, you allow this app to access your iFinance data according to the permissions above.</p>
    </div>
  </OAuthLayout></>,200)
})
authorizationRoutes.on(['POST','DELETE'],'/oauth/authorize', async (c) => {
  const data = stringForm(await form(c))
  let client:Awaited<ReturnType<typeof authorizeClient>>
  try { client=await authorizeClient(c,data) } catch(error) { return authorizationError(c,error) }
  if (c.req.method!=='DELETE'&&data._method!=='delete'&&data.approval==='allow') {
    const code=await issueCode(c,client,data)
    return oauthReturnPage(c,data.redirect_uri,{code,state:data.state,response_mode:client.authorizationResponseMode},data.display)
  }
  return oauthReturnPage(c,data.redirect_uri,{error:'access_denied',error_description:authorizationDeniedDescription,
    state:data.state,response_mode:client.authorizationResponseMode},data.display)
})
