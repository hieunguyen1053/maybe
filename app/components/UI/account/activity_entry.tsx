import { formatMoney, Money } from '../../../../lib/money'
import { Icon, TurboFrame } from '../../DS/buttonish'
import { entryUrl, TransferMatchActions, type TransactionListItem } from '../../../views/transactions/_table'

export function ActivityEntry({ entry }: { entry: TransactionListItem }) {
  const valuation = entry.kind === 'valuation'
  const trade = entry.kind === 'trade'
  const kind = valuation ? 'valuation' : trade ? 'trade' : 'transaction'
  const recordId = (valuation ? entry.valuation_id : trade ? entry.trade_id : entry.transaction_id) ?? entry.id
  const opening = entry.valuation_type === 'opening_anchor'
  const amount = new Money(entry.amount)
  const color = entry.category_color ?? (trade ? '#e99537' : 'var(--color-gray)')
  const category = entry.category_name ?? (trade ? 'Trade' : entry.transfer_id ? 'Transfer' : 'Uncategorized')
  const accountLabel = entry.transaction_kind === 'loan_payment' ? `Loan Payment • ${entry.account_name}`
    : entry.transfer_id ? `Transfer • ${entry.account_name}` : entry.account_name

  return <TurboFrame id={`entry_${entry.id}`}><TurboFrame id={`${kind}_${recordId}`}>
    <div class={`grid grid-cols-12 items-center gap-2 p-4 text-sm font-medium ${entry.excluded ? 'opacity-50' : 'text-primary'}`}>
      <div class="col-span-8 flex min-w-0 items-center gap-3 sm:gap-4">
        <input type="checkbox" class="checkbox checkbox--light" aria-label={`Select ${entry.name}`} value={entry.id}
          disabled={Boolean(entry.transfer_id)} data-id={entry.id} data-bulk-select-target="row" data-action="bulk-select#toggleRowSelection" />
        <span class="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-container-inset" style={valuation && opening ? 'color:#D444F1' : undefined}>
          {valuation ? <Icon size="sm" name={opening ? 'plus' : 'minus'} color="current" /> : Array.from(entry.name)[0]?.toUpperCase()}
        </span>
        <div class="min-w-0">
          <a class="block truncate hover:underline" href={entryUrl(entry)} data-turbo-frame="drawer" data-turbo-prefetch="false">{entry.name}</a>
          {kind === 'transaction' && <p class="hidden truncate text-xs font-normal text-secondary lg:block">{accountLabel}</p>}
          <TransferMatchActions entry={entry} />
        </div>
      </div>
      {!valuation && <div class="col-span-2 hidden lg:block"><span class="block truncate rounded-xl px-2 py-1 text-xs"
        style={`color:${color};background-color:color-mix(in srgb, ${color} 10%, transparent)`}>{category}</span></div>}
      <div class={`${valuation ? 'col-span-4' : 'col-span-4 lg:col-span-2'} justify-self-end whitespace-nowrap ${!valuation && amount.isNegative() ? 'text-green-600' : ''}`}>
        {formatMoney(valuation ? amount : amount.negated(), entry.currency)}
      </div>
    </div>
  </TurboFrame></TurboFrame>
}
