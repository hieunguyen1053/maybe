import { SettingsSection } from '../_section'

export function HostingShow({owner}:{owner:boolean}) {
  return <>
    <h1 class="text-primary text-3xl md:text-xl font-medium">Self-Hosting</h1>
    <SettingsSection title="Data cache">
      <div class="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div class="w-full md:w-2/3">
          <h3 class="font-medium text-primary">Clear data cache</h3>
          <p class="text-secondary text-sm">Rebuild calculated balances and holdings from saved transactions, valuations, prices, and exchange rates.</p>
        </div>
        {owner&&<a href="/settings/hosting/clear_cache" data-turbo-method="delete" class="button-secondary"
          data-turbo-confirm={JSON.stringify({title:'Clear data cache?',body:'Cached calculations will be rebuilt from the data in your household.',confirmText:'Clear data cache',variant:'outline-destructive'})}>Clear data cache</a>}
      </div>
    </SettingsSection>
  </>
}
