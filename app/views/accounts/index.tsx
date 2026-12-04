import { Buttonish, Icon } from '../../components/DS/buttonish'
import type { SyncVisibility } from '../../models/sync'
import type { AccountBalance } from '../../services/finance_compute'
import { AccountGroups } from './index/_account_groups'

export function AccountsIndex({accounts,syncing,locale}:{accounts:AccountBalance[];syncing:SyncVisibility;locale?:string}) {
  return <>
    <header class="flex justify-between items-center text-primary font-medium">
      <h1 class="text-xl">Accounts</h1>
      <div class="flex items-center gap-5"><div class="flex items-center gap-2">
        <form method="post" action="/accounts/sync_all" data-turbo-frame="_top">
          <Buttonish type="submit" variant="icon" icon="refresh-cw" label="Refresh accounts" disabled={syncing.family} />
        </form>
        <Buttonish href="/accounts/new?return_to=/accounts" icon="plus" frame="modal">New account</Buttonish>
      </div></div>
    </header>
    {accounts.length ? <div class="space-y-2">
      <details open class="group bg-container p-4 shadow-border-xs rounded-xl">
        <summary class="flex items-center gap-2 focus-visible:outline-hidden">
          <span class="group-open:rotate-90"><Icon name="chevron-right" /></span>
          <span class="flex items-center justify-center h-8 w-8 rounded-full bg-black/5"><Icon name="folder-pen" /></span>
          <span class="mr-auto text-sm font-medium text-primary">Other accounts</span>
        </summary>
        <AccountGroups accounts={accounts} syncing={syncing.accountIds} locale={locale} />
      </details>
    </div> : <div class="flex justify-center items-center h-[800px] text-sm">
      <div class="text-center flex flex-col items-center max-w-[300px]">
        <p class="text-primary mb-1 font-medium">No accounts yet</p>
        <p class="text-secondary mb-4">Add your first accounts to start tracking your finances.</p>
        <Buttonish href="/accounts/new" frame="modal">New account</Buttonish>
      </div>
    </div>}
  </>
}
