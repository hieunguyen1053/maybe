import { Buttonish, Icon, TurboFrame } from '../../components/DS/buttonish'
import { Tabs } from '../../components/DS/tabs'
import { accountables } from '../../models/account/accountable'
import type { AccountBalance } from '../../services/finance_compute'
import { formatMoney, Money } from '../../../lib/money'

export function AccountLogo({ name, color, size = 'md' }: { name: string; color: string; size?: 'sm' | 'md' }) {
  return <span class={`flex items-center justify-center shrink-0 rounded-full bg-container-inset font-medium ${size === 'sm' ? 'w-6 h-6 text-xs' : 'w-8 h-8 text-sm'}`}
    style={`color: ${color}`}>{Array.from(name)[0]}</span>
}

export function AccountSidebarTabs({ accounts, currency, path, mobile = false, tab = 'all' }: {
  accounts: AccountBalance[]; currency: string; path: string; mobile?: boolean; tab?: string
}) {
  const options = [
    { id: 'asset', name: 'Assets', add: 'New asset' }, { id: 'liability', name: 'Debts', add: 'New debt' }, { id: 'all', name: 'All', add: 'New account' },
  ]
  return <div id={mobile ? 'mobile-account-sidebar-tabs' : 'account-sidebar-tabs'}><Tabs active={tab} sessionKey="account_sidebar_tab" testid="account-sidebar-tabs"
    tabs={options.map((option) => ({
      ...option,
      content: <div class="space-y-2"><Buttonish icon="plus" variant="ghost" frame="modal" classes="w-full justify-start"
        href={`/accounts/new?step=method_select${option.id === 'all' ? '' : '&classification=' + option.id}`}>{option.add}</Buttonish>
        <div>{accountables.filter((kind) => option.id === 'all' || kind.classification === option.id).map((kind) => {
          const group = accounts.filter((account) => ['active','draft'].includes(account.status) && account.type === kind.type)
          if (!group.length) return null
          const open = group.some((account) => path === '/accounts/' + account.id)
          const total = group.reduce((sum, account) => sum.plus(account.converted ?? 0), new Money(0))
          return <div id={`${mobile ? 'mobile_' : ''}${option.id}_${kind.type}`}><details class="group" open={open}>
            <summary class="px-3 py-2 rounded-xl cursor-pointer flex items-center justify-between bg-surface">
              <div class="flex items-center gap-3"><span class="group-open:rotate-90"><Icon name="chevron-right" /></span><span class="text-sm text-primary font-medium">{kind.group}</span></div>
              <div class="ml-auto text-right grow">
                <p class="text-sm font-medium text-primary">{formatMoney(total, currency)}</p>
                <TurboFrame id={`${kind.type}_sparkline`} source={`/accountable_sparklines/${kind.type}`} loading="lazy"><div class="h-4"></div></TurboFrame>
              </div>
            </summary>
            <div class="mt-2"><div class="space-y-1">{group.map((account) => <a href={`/accounts/${account.id}`} title={account.name}
              class={`block flex items-center gap-2 px-3 py-2 rounded-lg ${path === '/accounts/' + account.id ? 'bg-container' : 'hover:bg-surface-hover'}`}>
              <AccountLogo name={account.name} color={kind.color} />
              <div class="min-w-0 grow"><div class="flex items-center gap-2 mb-0.5"><p class="text-sm text-primary font-medium truncate">{account.name}</p></div>
                <p class="text-sm text-secondary truncate">{kind.singular}</p></div>
              <div class="ml-auto text-right grow h-10"><p class="text-sm font-medium text-primary whitespace-nowrap">{formatMoney(account.balance, account.currency)}</p>
                <TurboFrame id={`sparkline_account_${account.id}`} source={`/accounts/${account.id}/sparkline`} loading="lazy"><div class="h-4"></div></TurboFrame>
              </div>
            </a>)}</div>
            <div class="my-2"><Buttonish href={`/${kind.path}/new?step=method_select`} icon="plus" variant="ghost" classes="w-full justify-start" frame="modal">New {kind.singular.toLowerCase()}</Buttonish></div></div>
          </details></div>
        })}</div>
      </div>,
    }))} /></div>
}
