import { accountables, accountableTypeNames } from '../../../models/account/accountable'
import type { AccountBalance } from '../../../services/finance_compute'
import { formatMoney, Money } from '../../../../lib/money'
import { AccountRow } from '../_account'

const groups = [...accountables].sort((left,right)=>accountableTypeNames[left.type].localeCompare(accountableTypeNames[right.type]))

export function AccountGroups({accounts,syncing,locale}:{accounts:AccountBalance[];syncing:ReadonlySet<string>;locale?:string}) {
  return <div class="space-y-4 mt-4">{groups.map((kind)=>{
    const group = accounts.filter(({type})=>type===kind.type)
    if (!group.length) return null
    const totals = new Map<string,InstanceType<typeof Money>>()
    for (const {currency,balance} of group) {
      totals.set(currency,(totals.get(currency)??new Money(0)).plus(balance))
    }
    return <div class="bg-container-inset p-1 rounded-xl">
      <div class="flex items-center px-4 py-2 text-xs font-medium text-secondary">
        <p>{kind.group}</p><span class="text-subdued mx-2">·</span><p>{group.length}</p>
        {!group.some(({id})=>syncing.has(id)) && <p class="ml-auto">{[...totals].map(([currency,amount])=>formatMoney(amount,currency,{locale})).join(' | ')}</p>}
      </div>
      <div class="bg-container rounded-lg shadow-border-xs">{group.map((account,index)=><>
        <AccountRow account={account} color={kind.color} syncing={syncing.has(account.id)} locale={locale}
          editPath={`/${kind.path}/${account.id}/edit?return_to=%2Faccounts`} />
        {index<group.length-1 && <hr class="border-tertiary mx-4" />}
      </>)}</div>
    </div>
  })}</div>
}
