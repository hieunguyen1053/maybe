import { formatMoney } from '../../../lib/money'
import { Icon, TurboFrame } from '../../components/DS/buttonish'
import type { Entry } from '../../models/ledger'

export function ValuationRow({entry,locale}: {entry:Entry;locale?:string}) {
  const opening = entry.valuation_type==='opening_anchor'
  const color = '#D444F1'
  const iconStyle = opening
    ? `color:${color};background-color:color-mix(in oklab,${color} 10%,transparent);border-color:color-mix(in oklab,${color} 10%,transparent)`
    : 'background-color:color-mix(in oklab,var(--color-gray-500) 10%,transparent);border-color:color-mix(in oklab,var(--color-gray-500) 10%,transparent)'
  return <TurboFrame id={`entry_${entry.id}`}><TurboFrame id={`valuation_${entry.valuation_id ?? entry.id}`}>
    <div class="p-4 grid grid-cols-12 items-center gap-2 text-primary text-sm font-medium">
      <div class="col-span-8 flex min-w-0 items-center gap-3 sm:gap-4">
        <input type="checkbox" id={`selection_entry_${entry.id}`} class="checkbox checkbox--light" aria-label={`Select ${entry.name}`} value={entry.id}
          data-id={entry.id} data-bulk-select-target="row" data-action="bulk-select#toggleRowSelection" />
        <div class="flex min-w-0 items-center gap-3">
          <span class={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${opening?'':'fg-gray theme-dark:text-gray-400'}`}
            style={iconStyle}>
            <Icon size="sm" name={opening?'plus':'minus'} color="current" />
          </span>
          <a class="truncate hover:underline" href={`/valuations/${entry.id}`} data-turbo-frame="drawer" data-turbo-prefetch="false">{entry.name}</a>
        </div>
      </div>
      <p class="col-span-4 justify-self-end whitespace-nowrap font-bold">{formatMoney(entry.amount,entry.currency,{locale})}</p>
    </div>
  </TurboFrame></TurboFrame>
}
