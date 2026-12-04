import { Field, Notice } from '../../layouts/application'
import type { OAuthApplication } from './index'

type FieldErrors = Partial<Record<'name'|'redirect_uri'|'confidential'|'scopes',string[]>>

export function ApplicationForm({ application, action, button='Save application', draft, fieldErrors }: {
  application?:OAuthApplication; action:string; button?:string; draft?:Record<string,unknown>; fieldErrors?:FieldErrors
}) {
  const value=(field:string,fallback:string)=>typeof draft?.[field]==='string'?draft[field] as string:fallback
  const confidential=draft?.confidential===undefined?Boolean(application?.confidential??1):
    draft.confidential===true||draft.confidential===1||draft.confidential==='1'||draft.confidential==='true'
  const errors=(field:keyof FieldErrors)=>fieldErrors?.[field]??[]
  const hasErrors=Boolean(fieldErrors&&Object.values(fieldErrors).some((messages)=>messages?.length))
  return <form method="post" action={action} class="grid max-w-2xl gap-4">
    {application&&<input type="hidden" name="_method" value="patch" />}
    {hasErrors&&<Notice message="Whoops! Check your form for possible errors" error />}
    <Field name="doorkeeper_application[name]" label="Name" value={value('name',application?.name??'')} required />
    {errors('name').map((message)=><p class="text-sm text-red-600 theme-dark:text-red-400">{message}</p>)}
    <label class="grid gap-1.5"><span class="text-sm font-medium">Redirect URI</span>
      <textarea class="form-field__input" name="doorkeeper_application[redirect_uri]" rows={3}>{value('redirect_uri',application?.redirect_uri??'')}</textarea>
      {errors('redirect_uri').map((message)=><p class="text-sm text-red-600 theme-dark:text-red-400">{message}</p>)}
      <span class="text-xs text-secondary">Enter one absolute callback URI per line.</span>
    </label>
    <label class="flex items-center gap-3"><input type="hidden" name="doorkeeper_application[confidential_default]" value="0" />
      <input type="checkbox" name="doorkeeper_application[confidential]" value="1" checked={Boolean(confidential)} />
      <span class="text-sm">Confidential application (can safely store a client secret)</span>
    </label>
      {errors('confidential').map((message)=><p class="text-sm text-red-600 theme-dark:text-red-400">{message}</p>)}
    <div class="grid gap-1.5">
      <Field name="doorkeeper_application[scopes]" label="Scopes" value={value('scope',application?.scope??'')} />
      {errors('scopes').map((message)=><p class="text-sm text-red-600 theme-dark:text-red-400">{message}</p>)}
      <span class="text-xs text-secondary">Separate scopes with spaces. Leave blank to use the default scopes.</span>
    </div>
    <div><button class="button">{button}</button></div>
  </form>
}
