import type { Child } from 'hono/jsx'
import type { queryEntries } from '../../models/ledger'
import { isTransferTransaction } from '../../models/transaction'
import { formatMoney, Money } from '../../../lib/money'
import { Icon, TurboFrame } from '../../components/DS/buttonish'
import { entryTotalsByCurrency } from '../../helpers/entries_helper'
import { displayLongDate } from '../../helpers/languages_helper'
import { TransactionCategory, transferDestinationType } from './_transaction_category'

export type TransactionListItem = Awaited<ReturnType<typeof queryEntries>>['entries'][number]
type Item = TransactionListItem
export function entryUrl(entry: Item) {
  if (entry.kind === 'trade') return `/trades/${entry.id}`
  if (entry.kind === 'valuation') return `/valuations/${entry.id}`
  if (entry.transfer_id) return `/transfers/${entry.transfer_id}`
  return `/transactions/${entry.id}`
}

export function TransferMatchActions({ entry }: { entry: TransactionListItem }) {
  if (!entry.transfer_id) return null
  const id = `transfer_match_transaction_${entry.transaction_id ?? entry.id}`
  if (entry.transfer_status === 'confirmed') {
    const destination = transferDestinationType(entry)
    const label = destination && ['credit_card','loan','other_liability'].includes(destination) ? 'Payment is confirmed' : 'Transfer is confirmed'
    return <div id={id} class="mt-1 flex items-center text-xs text-secondary"><span title={label} role="img" aria-label={label}><Icon name="link-2" size="sm" /></span></div>
  }
  if (entry.transfer_status !== 'pending') return null
  const action = `/transfers/${entry.transfer_id}`
  const statusPath = (status:string)=>action+'?'+new URLSearchParams({'transfer[status]':status})
  return <div id={id} class="mt-1 flex flex-wrap items-center gap-1 text-xs text-secondary">
    <span class="max-w-full rounded-full bg-surface-inset px-2 py-0.5 wrap-anywhere">Auto-matched</span>
    <form method="post" action={statusPath('confirmed')} data-turbo-frame="_top">
      <input type="hidden" name="_method" value="patch" />
      <button type="submit" class="flex items-center hover:text-primary" title="Confirm match" aria-label="Confirm transfer match"><Icon name="check" size="sm" color="current" /></button>
    </form>
    <form method="post" action={statusPath('rejected')} data-turbo="false">
      <input type="hidden" name="_method" value="patch" />
      <button type="submit" class="flex items-center hover:text-primary" title="Reject match" aria-label="Reject transfer match"><Icon name="x" size="sm" color="current" /></button>
    </form>
  </div>
}

const compactColumns = 'grid grid-cols-[minmax(0,1fr)_minmax(0,38%)] gap-2 @min-[26rem]/day-panel:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_minmax(0,32%)]'
const columnHeadings = 'text-xs uppercase font-medium text-secondary'
const rowDividers = 'divide-y divide-gray-100 theme-dark:divide-gray-700'

export function TransactionTableHeader({ compact = false }: { compact?: boolean }) {
  const selectPage = <input type="checkbox" class="checkbox checkbox--light" aria-label="Select all"
    data-bulk-select-target="page" data-action="bulk-select#togglePageSelection" />
  if (compact) return <div class={`${compactColumns} ${columnHeadings} bg-container-inset px-3 py-2`}>
    <div class="flex min-w-0 items-center gap-2">{selectPage}<p class="wrap-anywhere">Transaction</p></div>
    <p class="hidden @min-[26rem]/day-panel:block">Category</p><p class="text-right">Amount</p>
  </div>
  return <>
    <div class={`grid-cols-12 bg-container-inset rounded-xl px-5 py-3 ${columnHeadings} items-center mb-4 hidden md:grid`}>
      <div class="pl-0.5 col-span-8 flex items-center gap-4">{selectPage}<p>Transaction</p></div>
      <p class="col-span-2">Category</p><p class="col-span-2 justify-self-end">Amount</p>
    </div>
    <div class={`md:hidden px-2 mb-2 flex items-center gap-2 ${columnHeadings}`}>{selectPage}<span>Transaction</span></div>
  </>
}

export function TransactionDayGroup({ date, entries, compact = false, titleId, children, locale }: {
  date: string; entries: TransactionListItem[]; compact?: boolean; titleId?: string; children?: Child; locale?:string
}) {
  const heading = displayLongDate(date,locale)
  const rows = entries.map((entry) => <TransactionRow entry={entry} compact={compact} locale={locale} />)
  return <div id={`entry-group-${date}`} class="rounded-xl bg-container-inset p-1"
    data-bulk-select-target="group">
    <div class={`flex items-center justify-between py-2 text-xs font-medium text-secondary ${compact ? 'px-3' : 'px-4'}`}>
      <div class="flex items-center gap-4 pl-0.5">
        {(!compact || rows.length > 0) && <input type="checkbox" id={`selection_entry_${date}`} data-action="bulk-select#toggleGroupSelection"
          class="checkbox checkbox--light" aria-label={`Select ${heading}`} />}
        <h3 id={titleId} class="space-x-1.5 uppercase"><span>{heading}</span><span>·</span><span>{entries.length}</span></h3>
      </div>
      {!compact && <div id={`entry-group-${date}-totals`}>{entryTotalsByCurrency(entries,locale)}</div>}
    </div>
    <div class={`rounded-xl bg-container shadow-border-xs ${compact ? '' : rowDividers}`}>
      {children}
      {compact && rows.length ? <div class={rowDividers}>{rows}</div> : rows}
    </div>
  </div>
}

export function EntryAvatar({entry}:{entry:TransactionListItem}) {
  if(entry.kind==='transaction'&&entry.merchant_logo_url)
    return <img src={entry.merchant_logo_url} class="h-6 w-6 shrink-0 rounded-full" loading="lazy" alt="" />
  const color='var(--color-gray-500)'
  return <div class="fg-gray flex h-6 w-6 shrink-0 items-center justify-center rounded-full border"
    style={`background-color:color-mix(in oklab,${color} 10%,transparent);border-color:color-mix(in oklab,${color} 10%,transparent)`}>
    <span class="text-center text-xs font-medium uppercase">{Array.from(entry.name)[0]}</span>
  </div>
}

export function OneTimeMarker({entry}:{entry:TransactionListItem}) {
  if(entry.transaction_kind!=='one_time') return null
  const label=`One-time ${entry.amount.startsWith('-')?'income':'expense'} (excluded from averages)`
  return <span class="flex shrink-0 items-center text-orange-500" title={label} aria-label={label}><Icon name="asterisk" size="sm" color="current" /></span>
}

export function TransactionRow({ entry, compact = false,locale='en' }: { entry: TransactionListItem; compact?: boolean;locale?:string }) {
  const amount = new Money(entry.amount)
  const drawer = entryUrl(entry)
  const transfer = isTransferTransaction(entry)
  const accountLabel = transfer ? `${entry.transaction_kind==='loan_payment'?'Loan Payment':'Transfer'} • ${entry.account_name}` : undefined
  const row = <>
    <div class={compact ? 'col-start-1 row-start-1 flex min-w-0 items-start gap-2' : 'col-span-7 md:col-span-8 flex items-center gap-3 min-w-0'}>
      <input type="checkbox" class="checkbox checkbox--light shrink-0" aria-label={`Select ${entry.name}`} value={entry.id}
        data-bulk-select-target="row" data-action="bulk-select#toggleRowSelection" data-id={entry.id} disabled={Boolean(entry.transfer_id)} />
      <div class={`flex min-w-0 gap-2 ${compact ? 'items-start' : 'items-center'}`}>
        <EntryAvatar entry={entry} />
        <div class="min-w-0">
          <div class="flex min-w-0 items-center gap-1">
            <a href={drawer} data-turbo-frame="drawer" class={`block font-medium hover:underline ${compact ? 'min-w-0 wrap-anywhere' : 'truncate'}`}>{entry.name}</a>
            <OneTimeMarker entry={entry} />
            {!compact && <TransferMatchActions entry={entry} />}
          </div>
          <span class={compact ? 'block wrap-anywhere text-xs text-secondary' : 'text-xs text-secondary'}>
            {accountLabel ? accountLabel : <a href={`/accounts/${entry.account_id}?tab=transactions`} data-turbo-frame="_top" class="hover:underline">{entry.account_name}</a>}
          </span>
          {compact && <TransferMatchActions entry={entry} />}
        </div>
      </div>
    </div>
    <div class={`min-w-0 text-secondary ${compact ? 'col-start-1 row-start-2 @min-[26rem]/day-panel:col-start-2 @min-[26rem]/day-panel:row-start-1' : 'hidden md:block md:col-span-2'}`}>
      <TransactionCategory entry={entry} />
    </div>
    <div class={`text-right font-medium tabular-nums ${compact ? 'col-start-2 row-start-1 wrap-anywhere @min-[26rem]/day-panel:col-start-3' : 'col-span-5 md:col-span-2 whitespace-nowrap'} ${
      entry.amount.startsWith('-') ? 'text-green-600 theme-dark:text-green-400' : ''}`}>
      {transfer ? '+/- ' + formatMoney(amount.abs(), entry.currency,{locale}) : formatMoney(amount.negated(), entry.currency,{locale})}</div>
  </>
  return <TurboFrame id={`entry_${entry.id}`} classes={compact ? 'block' : undefined}><TurboFrame id={`transaction_${entry.id}`}>
    <div class={compact ? `${compactColumns} items-start px-3 py-2 text-sm` : 'grid grid-cols-12 px-4 py-3 items-center text-sm gap-2'}>{row}</div>
  </TurboFrame></TurboFrame>
}
