import { Buttonish, FilledIcon, Icon } from '../../../components/DS/buttonish'
import { localTimestampFormatter, timeAgoInWords } from '../../../helpers/date'
import type { Scope } from '../../../../config/worker_types'
import { SettingsSection } from '../_section'

export type ActiveKey = {name:string;scope:Scope;created_at:string;last_used_at:string|null}

export function ApiKeySettings({active,token,requestOrigin,timeZone}: {
  active:ActiveKey|undefined;token:string|null;requestOrigin:string;timeZone:string
}) {
  const format = localTimestampFormatter(timeZone)
  const now = new Date()
  const time = (value:string)=><time datetime={value} title={format(value,'%B %d, %Y at %I:%M %p')}>{timeAgoInWords(value,now)} ago</time>
  return <>
    <h1 class="text-xl font-medium text-primary">API Key</h1>
    {active?<SettingsSection title="Your API Key" subtitle="Manage your API key for programmatic access to your iFinance data.">
      <div class="space-y-4">
        <div class="flex justify-between items-center gap-3 p-3 shadow-border-xs bg-container rounded-lg">
          <div class="flex items-center gap-3">
            <FilledIcon icon="key" />
            <div class="text-sm space-y-1">
              <p class="text-primary font-medium">{active.name}</p>
              <p class="text-secondary">Created {time(active.created_at)} · {active.last_used_at?<>Last used {time(active.last_used_at)}</>:'Never used'}</p>
            </div>
          </div>
          <span class="rounded-md bg-success text-success-foreground px-2 py-1 text-xs font-medium">Active</span>
        </div>
        <div class="bg-surface-inset rounded-xl p-4">
          <h2 class="font-medium text-primary mb-3">Permissions</h2>
          <span class="inline-flex items-center gap-1 px-2 py-1 bg-inverse text-inverse rounded-full text-xs font-medium">
            <Icon name="shield-check" size="sm" color="current" />{active.scope==='read_write'?'Read/Write':'Read Only'}
          </span>
        </div>
        {token?<div class="bg-surface-inset rounded-xl p-4" data-turbo-temporary>
          <h2 class="font-medium text-primary mb-3">Your API Key</h2>
          <div class="bg-container rounded-lg p-3 border border-primary" data-controller="clipboard">
            <div class="flex flex-wrap items-center justify-between gap-3">
              <code id="api-key-display" class="font-mono text-sm text-primary break-all" data-clipboard-target="source">{token}</code>
              <button type="button" data-action="clipboard#copy" class="flex items-center gap-2 rounded-lg hover:bg-surface-hover px-3 py-2 text-sm">
                <span data-clipboard-target="iconDefault" class="flex items-center gap-2"><Icon name="copy" size="sm" />Copy API Key</span>
                <span data-clipboard-target="iconSuccess" class="hidden flex items-center gap-2"><Icon name="check" size="sm" />Copied</span>
              </button>
            </div>
          </div>
        </div>:<p class="text-sm text-secondary">Create a replacement if you no longer have this key.</p>}
        <div class="bg-surface-inset rounded-xl p-4">
          <h2 class="font-medium text-primary mb-3">How to use your API key</h2>
          <p class="text-secondary text-sm mb-3">Include the key in the <code>X-Api-Key</code> header.</p>
          <code class="block rounded-lg bg-container border border-primary p-3 text-sm break-all">{`curl -H "X-Api-Key: YOUR_API_KEY" ${requestOrigin}/api/v1/accounts`}</code>
        </div>
        <div class="flex flex-col sm:flex-row gap-3 pt-4 border-t border-primary">
          <Buttonish href="/settings/api_key/new?regenerate=true" variant="secondary">Create New Key</Buttonish>
          <a href="/settings/api_key" data-turbo-method="delete" data-turbo-confirm="Are you sure you want to revoke this API key?"
            class="inline-flex items-center justify-center rounded-lg border border-destructive px-3 py-2 text-sm text-destructive font-medium">Revoke Key</a>
        </div>
      </div>
    </SettingsSection>:<SettingsSection title="Create your API key" subtitle="Get programmatic access to your iFinance data">
      <div class="space-y-4">
        <div class="flex items-start gap-3 p-3 shadow-border-xs bg-container rounded-lg">
          <FilledIcon icon="key" />
          <p class="text-sm text-secondary">An API key gives your applications access to accounts, balances, and transaction history.</p>
        </div>
        <Buttonish href="/settings/api_key/new">Create API Key</Buttonish>
      </div>
    </SettingsSection>}
  </>
}
