import { Field, Select } from '../../layouts/application'
import type { OAuthApplication } from './index'

export function ApplicationForm({ application, action, button='Save application' }: {
  application?:OAuthApplication; action:string; button?:string
}) {
  const confidential=application?.confidential??1
  return <form method="post" action={action} class="grid max-w-2xl gap-4">
    {application&&<input type="hidden" name="_method" value="patch" />}
    <Field name="doorkeeper_application[name]" label="Name" value={application?.name} required />
    <label class="grid gap-1.5"><span class="text-sm font-medium">Redirect URI</span>
      <textarea class="form-field__input" name="doorkeeper_application[redirect_uri]" rows={3}>{application?.redirect_uri??''}</textarea>
      <span class="text-xs text-secondary">Enter one absolute callback URI per line.</span>
    </label>
    <label class="flex items-center gap-3"><input type="hidden" name="doorkeeper_application[confidential_default]" value="0" />
      <input type="checkbox" name="doorkeeper_application[confidential]" value="1" checked={Boolean(confidential)} />
      <span class="text-sm">Confidential application (can safely store a client secret)</span>
    </label>
    <Select name="doorkeeper_application[scopes]" label="Maximum permission" selected={application?.scope??'read'} options={[
      {value:'read',label:'Read only'},{value:'read_write',label:'Read and write'},
    ]} />
    <div><button class="button">{button}</button></div>
  </form>
}
