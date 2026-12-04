import { formatMoney, Money } from '../../../lib/money'
import { Icon } from '../../components/DS/buttonish'
import { displayLongDate } from '../../helpers/languages_helper'
import type { Entry } from '../../models/ledger'
import { isTransferTransaction } from '../../models/transaction'

export function TransactionHeader({entry,locale}:{entry:Entry;locale?:string}) {
  return <header id={`header_entry_${entry.id}`} class="mb-4 space-y-1">
    <div class="flex items-center gap-4">
      <h3 class="font-medium"><span class="text-2xl">{formatMoney(new Money(entry.amount).negated(),entry.currency,{locale})}</span>{' '}
        <span class="text-lg text-secondary">{entry.currency}</span></h3>
      {isTransferTransaction(entry)&&<Icon name="arrow-right-left" />}
    </div>
    <span class="text-sm text-secondary">{displayLongDate(entry.date,locale)}</span>
  </header>
}
