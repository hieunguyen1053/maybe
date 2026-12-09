import { formatMoney } from '../../../lib/money'
import type { Entry } from '../../models/ledger'
import { displayLongDate } from '../../helpers/languages_helper'

export function ValuationHeader({entry,locale}: {entry:Entry;locale?:string}) {
  return <header id={`header_entry_${entry.id}`} class="mb-4 space-y-1">
    <span class="text-secondary text-sm">{entry.name}</span>
    <h3 class="font-medium text-2xl">{formatMoney(entry.amount,entry.currency,{locale})}</h3>
    <span class="text-sm text-secondary">{displayLongDate(entry.date,locale)}</span>
  </header>
}
