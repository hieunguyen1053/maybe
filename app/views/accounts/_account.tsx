import { Buttonish, Icon, TurboFrame } from '../../components/DS/buttonish'
import { Toggle } from '../../components/DS/toggle'
import { accountSubtypeLabel } from '../../helpers/accounts_helper'
import type { AccountBalance } from '../../services/finance_compute'
import { formatMoney } from '../../../lib/money'
import { AccountLogo } from './_logo'

export function AccountRow({account,editPath,color,syncing,locale}:{
  account:AccountBalance; editPath:string; color:string; syncing:boolean;locale?:string
}) {
  const path = `/accounts/${account.id}`
  const deleting = account.status==='pending_deletion'
  const draft = account.status==='draft'
  const active = account.status==='active'
  const textColor = active ? 'text-primary' : 'text-subdued'
  const toggleId = `account_${account.id}_active`

  return <TurboFrame id={`account_${account.id}`}><div class="p-4 flex items-center justify-between gap-3 group/account">
    <div class="flex items-center gap-3">
      <AccountLogo name={account.name} color={color} />
      <div>{deleting
        ? <p class="text-sm font-medium text-primary">{account.name} <span class="text-red-500 theme-dark:text-red-400 animate-pulse">(deletion in progress...)</span></p>
        : <><a href={path} data-turbo-frame="_top" class={`${textColor} text-sm font-medium hover:underline`}>{account.name}</a>
          <p class="text-sm text-secondary truncate">{accountSubtypeLabel(account,'long')}</p></>}
      </div>
      {!deleting && <a href={editPath} data-turbo-frame="modal" aria-label={`Edit ${account.name}`}
        class="group-hover/account:flex group-focus-within/account:flex hidden hover:opacity-80 items-center justify-center"><Icon name="pencil-line" size="sm" /></a>}
    </div>
    <div class="flex items-center gap-8">
      {!draft && (syncing
        ? <div role="status" aria-label="Syncing balance" class="w-16 h-6 bg-loader rounded-full animate-pulse" />
        : <p class={`text-sm font-medium ${textColor}`}>{formatMoney(account.balance,account.currency,{locale})}</p>)}
      {draft && <Buttonish href={editPath} variant="outline" frame="modal">Complete setup</Buttonish>}
      {(active || account.status==='disabled') && <form action={path+'/toggle_active'} method="post" data-turbo-frame="_top" data-controller="auto-submit-form">
        <input type="hidden" name="_method" value="patch" />
        <Toggle id={toggleId} name="active" label={`Enable ${account.name}`} input={{checked:active,'data-auto-submit-form-target':'auto'}} />
      </form>}
    </div>
  </div></TurboFrame>
}
