import { Buttonish } from '../../../components/DS/buttonish'
import type { OAuthApplication } from './index'

export function ApplicationShow({ application, secret }: { application:OAuthApplication; secret?:string }) {
  const redirects=application.redirect_uri.split(/\s+/).filter(Boolean)
  return <div class="space-y-6">
    <header class="border-b border-secondary pb-4"><h1 class="text-2xl font-medium">Application: {application.name}</h1></header>
    <dl class="space-y-4 text-sm">
      <div><dt class="text-secondary">Application ID</dt><dd><code>{application.id}</code></dd></div>
      <div><dt class="text-secondary">Application secret</dt><dd><code class="break-all">{secret??'Secret is stored securely and shown only once.'}</code></dd></div>
      <div><dt class="text-secondary">Scopes</dt><dd><code>{application.scope}</code></dd></div>
      <div><dt class="text-secondary">Confidential</dt><dd>{application.confidential?'Yes':'No'}</dd></div>
      <div><dt class="mb-2 text-secondary">Callback URLs</dt><dd class="space-y-2">{redirects.map((uri)=>{
        const params=new URLSearchParams({client_id:application.id,redirect_uri:uri,response_type:'code',scope:application.scope})
        return <div class="flex flex-wrap items-center justify-between gap-2"><code class="break-all">{uri}</code>
          <Buttonish href={'/oauth/authorize?'+params.toString()} variant="outline">Authorize</Buttonish></div>
      })}</dd></div>
    </dl>
    <div class="mt-5 flex justify-end gap-2"><Buttonish href={'/oauth/applications/'+application.id+'/edit'} variant="outline">Edit</Buttonish>
      <a class="button-secondary text-red-600 theme-dark:text-red-400" href={'/oauth/applications/'+application.id} data-turbo-method="delete"
        data-turbo-confirm="Delete this OAuth application?">Delete</a></div>
  </div>
}
