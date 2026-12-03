import { formatMoney, Money } from '../../../../lib/money'
import { TurboFrame } from '../../DS/buttonish'
import { EntryAvatar, entryUrl, OneTimeMarker, TransferMatchActions, type TransactionListItem } from '../../../views/transactions/_table'
import { ValuationRow } from '../../../views/valuations/_valuation'
import { TransactionCategory } from '../../../views/transactions/_transaction_category'
import { isTransferTransaction } from '../../../models/transaction'

export function ActivityEntry({ entry }: { entry: TransactionListItem }) {
  if (entry.kind==='valuation') return <ValuationRow entry={entry} />
  const trade = entry.kind === 'trade'
  const kind = trade ? 'trade' : 'transaction'
  const recordId = (trade ? entry.trade_id : entry.transaction_id) ?? entry.id
  const amount = new Money(entry.amount)
  const color = entry.category_color ?? (trade ? '#e99537' : 'var(--color-gray)')
  const category = entry.category_name ?? (trade ? 'Trade' : entry.transfer_id ? 'Transfer' : 'Uncategorized')
  const accountLabel = entry.transaction_kind === 'loan_payment' ? `Loan Payment • ${entry.account_name}`
    : isTransferTransaction(entry) ? `Transfer • ${entry.account_name}` : undefined

  return <TurboFrame id={`entry_${entry.id}`}><TurboFrame id={`${kind}_${recordId}`}>
    <div class={`grid grid-cols-12 items-center gap-2 p-4 text-sm font-medium ${entry.excluded ? 'opacity-50' : 'text-primary'}`}>
      <div class="col-span-8 flex min-w-0 items-center gap-3 sm:gap-4">
        <input type="checkbox" class="checkbox checkbox--light" aria-label={`Select ${entry.name}`} value={entry.id}
          disabled={Boolean(entry.transfer_id)} data-id={entry.id} data-bulk-select-target="row" data-action="bulk-select#toggleRowSelection" />
        <EntryAvatar entry={entry} />
        <div class="min-w-0">
          <div class="flex min-w-0 items-center gap-1">
            <a class="block truncate hover:underline" href={entryUrl(entry)} data-turbo-frame="drawer" data-turbo-prefetch="false">{entry.name}</a>
            {kind==='transaction'&&<OneTimeMarker entry={entry} />}
          </div>
          {kind === 'transaction' && <p class="hidden truncate text-xs font-normal text-secondary lg:block">
            {accountLabel ?? <a href={`/accounts/${entry.account_id}?tab=transactions`} data-turbo-frame="_top" class="hover:underline">{entry.account_name}</a>}
          </p>}
          <TransferMatchActions entry={entry} />
        </div>
      </div>
      <div class="col-span-2 hidden lg:block min-w-0">{trade
        ? <span class="block truncate rounded-xl px-2 py-1 text-xs"
          style={`color:${color};background-color:color-mix(in srgb, ${color} 10%, transparent)`}>{category}</span>
        : <TransactionCategory entry={entry} />}</div>
      <div class={`col-span-4 lg:col-span-2 justify-self-end whitespace-nowrap ${amount.isNegative() ? 'text-green-600' : ''}`}>
        {formatMoney(amount.negated(),entry.currency)}
      </div>
    </div>
  </TurboFrame></TurboFrame>
}
