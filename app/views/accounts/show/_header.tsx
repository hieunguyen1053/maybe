import { Buttonish } from '../../../components/DS/buttonish'
import type { Account } from '../../../models/ledger'
import { AccountLogo } from '../_logo'
import { AccountMenu } from './_menu'

export function AccountHeader({account,editPath,color,subtitle,syncing}:{
  account:Account; editPath:string; color:string; subtitle?:string; syncing:boolean
}) {
  return <header class="space-y-4">
    <div class="flex items-center gap-4">
      <div class="flex items-center gap-3 overflow-hidden">
        <AccountLogo name={account.name} color={color} />
        <div class="flex items-center gap-2"><div class="truncate">
          <div class="flex items-center gap-3">
            <h2 class={`font-medium text-xl truncate${syncing?' animate-pulse':''}`}>{account.name}</h2>
            {account.status==='draft' && <Buttonish href={editPath} variant="outline" frame="modal" classes="text-xs">Complete setup</Buttonish>}
          </div>
          {subtitle && <p class="text-sm text-secondary">{subtitle}</p>}
        </div></div>
      </div>
      <div class="flex items-center gap-1 ml-auto">
        <form method="post" action={`/accounts/${account.id}/sync`} data-turbo-frame="_top">
          <Buttonish type="submit" variant="icon" icon="refresh-cw" label="Sync account" disabled={syncing} />
        </form>
        <AccountMenu account={account} editPath={editPath} />
      </div>
    </div>
  </header>
}
