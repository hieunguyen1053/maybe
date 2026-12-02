import { Buttonish } from '../../../components/DS/buttonish'
import { Field, Notice } from '../../layouts/application'
import { SettingsSection } from '../_section'

const permissions = [
  {value:'read',label:'Read Only',description:'View your accounts, transactions, and balances'},
  {value:'read_write',label:'Read/Write',description:'View your data and create new transactions'},
]

export function ApiKeyForm({replacing,name='',scope,error}: {replacing:boolean;name?:string;scope?:string;error?:string}) {
  return <>
    <h1 class="text-xl font-medium text-primary">Create New API Key</h1>
    <SettingsSection title="Create New API Key" subtitle="Generate a key for programmatic access to your iFinance data.">
      <form method="post" action="/settings/api_key" class="space-y-4">
        <Notice message={error} error />
        <Field name="api_key[name]" label="API Key Name" value={name} placeholder="e.g., My Budget App, Portfolio Tracker" maxLength={120} required />
        <fieldset class="space-y-2">
          <legend class="mb-2 text-sm font-medium text-primary">Permissions</legend>
          {permissions.map(({value,label,description})=><label class="flex items-start gap-3 bg-surface-inset rounded-lg p-3 border border-primary cursor-pointer">
            <input type="radio" name="api_key[scopes]" value={value} checked={scope===value} required class="mt-1" />
            <span><span class="block font-medium text-primary">{label}</span><span class="block text-sm text-secondary mt-1">{description}</span></span>
          </label>)}
        </fieldset>
        {replacing&&<p class="text-sm text-secondary">Creating a replacement revokes your current key.</p>}
        <div class="flex justify-end gap-3 pt-4 border-t border-primary">
          <Buttonish href="/settings/api_key" variant="ghost">Cancel</Buttonish>
          <Buttonish type="submit">Create API Key</Buttonish>
        </div>
      </form>
    </SettingsSection>
  </>
}
