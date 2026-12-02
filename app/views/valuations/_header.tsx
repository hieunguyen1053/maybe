import { formatMoney } from '../../../lib/money'
import type { Entry } from '../../models/ledger'
import { displayLongDate } from '../layouts/application'

export function ValuationHeader({entry}: {entry:Entry}) {
  return <header id={`header_entry_${entry.id}`} class="mb-4 space-y-1">
    <span class="text-secondary text-sm">{entry.name}</span>
    <h3 class="font-medium text-2xl">{formatMoney(entry.amount,entry.currency)}</h3>
    <span class="text-sm text-secondary">{displayLongDate(entry.date)}</span>
  </header>
}
