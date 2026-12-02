import type { queryEntries } from '../../models/ledger'
import { formatMoney, Money } from '../../../lib/money'
import { TurboFrame } from '../../components/DS/buttonish'

export type TransactionListItem = Awaited<ReturnType<typeof queryEntries>>['entries'][number]
type Item = TransactionListItem
export function entryUrl(entry: Item) {
  if (entry.kind === 'trade') return `/trades/${entry.id}`
  if (entry.kind === 'valuation') return `/valuations/${entry.id}`
  if (entry.transfer_id) return `/transfers/${entry.transfer_id}`
  return `/transactions/${entry.id}`
}

export function TransferMatchActions({ entry }: { entry: TransactionListItem }) {
  if(!entry.transfer_id||entry.transfer_status!=='pending') return null
  return <div class="mt-1 flex items-center gap-2 text-xs text-secondary">
    <span>Auto-matched</span>
    <form method="post" action={`/transfers/${entry.transfer_id}`} data-turbo-frame="_top">
      <input type="hidden" name="_method" value="patch" /><input type="hidden" name="transfer[status]" value="confirmed" />
      <button type="submit" class="link" aria-label="Confirm transfer match">Confirm</button>
    </form>
    <form method="post" action={`/transfers/${entry.transfer_id}`} data-turbo-frame="_top">
      <input type="hidden" name="_method" value="patch" /><input type="hidden" name="transfer[status]" value="rejected" />
      <button type="submit" class="link" aria-label="Reject transfer match">Reject</button>
    </form>
  </div>
}

export function TransactionRow({ entry }: { entry: TransactionListItem }) {
  const amount = new Money(entry.amount)
  return <TurboFrame id={`entry_${entry.id}`}><TurboFrame id={`transaction_${entry.id}`}><div class="grid grid-cols-12 px-4 py-3 items-center text-sm gap-2">
    <div class="col-span-7 md:col-span-8 flex items-center gap-3 min-w-0"><input type="checkbox" class="checkbox checkbox--light"
      aria-label={`Select ${entry.name}`} value={entry.id} data-bulk-select-target="row" data-action="bulk-select#toggleRowSelection" data-id={entry.id} disabled={Boolean(entry.transfer_id)} />
      <div class="min-w-0"><a href={entryUrl(entry)} data-turbo-frame="drawer"
        class="block truncate font-medium hover:underline">{entry.name}</a><span class="text-xs text-secondary">{entry.account_name}</span>
        <TransferMatchActions entry={entry} />
      </div></div>
    <div class="hidden md:block md:col-span-2 truncate text-secondary">{entry.category_name ?? (entry.transfer_id ? 'Transfer' : 'Uncategorized')}</div>
    <div class={`col-span-5 md:col-span-2 text-right whitespace-nowrap font-medium tabular-nums ${entry.amount.startsWith('-') ? 'text-green-600' : ''}`}>
      {entry.transfer_id ? '+/- ' + formatMoney(amount.abs(), entry.currency) : formatMoney(amount.negated(), entry.currency)}</div>
  </div></TurboFrame></TurboFrame>
}
