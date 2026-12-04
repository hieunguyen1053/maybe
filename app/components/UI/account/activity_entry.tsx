import { formatMoney, Money } from '../../../../lib/money'
import { TurboFrame } from '../../DS/buttonish'
import { EntryAvatar, entryUrl, OneTimeMarker, TransferMatchActions, type TransactionListItem } from '../../../views/transactions/_table'
import { ValuationRow } from '../../../views/valuations/_valuation'
import { TransactionCategory } from '../../../views/transactions/_transaction_category'
import { isTransferTransaction } from '../../../models/transaction'
import { workerColorLabelStyle } from '../../../views/shared/color_contrast'

export function ActivityEntry({ entry,locale }: { entry: TransactionListItem;locale?:string }) {
  if (entry.kind==='valuation') return <ValuationRow entry={entry} locale={locale} />
  const trade = entry.kind === 'trade'
  const kind = trade ? 'trade' : 'transaction'
  const recordId = (trade ? entry.trade_id : entry.transaction_id) ?? entry.id
  const amount = new Money(entry.amount)
  const color = entry.category_color ?? (trade ? '#e99537' : 'var(--color-gray)')
  const category = entry.category_name ?? (trade ? 'Trade' : entry.transfer_id ? 'Transfer' : 'Uncategorized')
  const rowColor = entry.excluded ? trade ? 'text-gray-400 bg-gray-25 theme-dark:text-gray-300 theme-dark:bg-gray-800'
    : 'opacity-50 text-gray-400 theme-dark:opacity-100 theme-dark:text-gray-400' : 'text-primary'
  const accountLabel = entry.transaction_kind === 'loan_payment' ? `Loan Payment • ${entry.account_name}`
    : isTransferTransaction(entry) ? `Transfer • ${entry.account_name}` : undefined

  return <TurboFrame id={`entry_${entry.id}`}><TurboFrame id={`${kind}_${recordId}`}>
    <div class={`grid grid-cols-12 items-center p-4 text-sm font-medium ${rowColor}`}>
      <div class={`col-span-8 flex min-w-0 items-center ${trade?'gap-4':'gap-3 lg:gap-4 pr-4 lg:pr-10'}`}>
        <input type="checkbox" id={`selection_entry_${entry.id}`} name={`selection_entry_${entry.id}`} value="1" class="checkbox checkbox--light" aria-label={`Select ${entry.name}`}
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
      <div class={`${trade?'col-span-2 flex items-center':'col-span-2 hidden lg:flex items-center'} min-w-0`}>{trade
        ? <span class="worker-color-label flex items-center gap-1 rounded-full border px-1.5 py-1 text-sm font-medium truncate"
          style={`${workerColorLabelStyle(color)};background-color:color-mix(in oklab, ${color} 10%, transparent);border-color:color-mix(in oklab, ${color} 10%, transparent)`}>{category}</span>
        : <TransactionCategory entry={entry} />}</div>
      <div class={`justify-self-end whitespace-nowrap ${trade?'col-span-2 text-sm font-medium':'col-span-4 lg:col-span-2'} ${amount.isNegative() ? 'text-green-600 theme-dark:text-green-400' : ''}`}>
        {formatMoney(amount.negated(),entry.currency,{locale})}
      </div>
    </div>
  </TurboFrame></TurboFrame>
}
