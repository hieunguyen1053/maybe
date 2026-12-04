import type { Account } from '../../models/ledger'

export type PropertyTab = 'overview' | 'value' | 'address'

export function PropertyFormTabs({ account, active }: { account?:Account; active:PropertyTab }) {
  const path = account ? `/properties/${account.id}` : undefined
  const tabs = [['overview','Overview','edit'],['value','Value','balances'],['address','Address','address']] as const
  return <nav class="flex flex-col gap-0.5 w-[156px] shrink-0" aria-label="Property setup">
    {tabs.map(([key,label,route])=>{
      const selected = key===active
      const classes = 'flex items-center px-3 py-2 rounded-lg text-sm font-medium '+(selected?'bg-surface-inset text-primary':'text-secondary')
      return path ? <a class={classes+' cursor-pointer hover:bg-surface-inset-hover hover:text-primary'} href={`${path}/${route}`}
        data-turbo-frame="modal" aria-current={selected?'step':undefined}>{label}</a>
        : <span class={classes} aria-current={selected?'step':undefined}>{label}</span>
    })}
  </nav>
}
