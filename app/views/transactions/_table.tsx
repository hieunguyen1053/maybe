import type { queryEntries } from '../../models/ledger'
import { displayDate, Empty, flowMoney } from '../layouts/application'
import { formatMoney } from '../../../lib/money'

type Item = Awaited<ReturnType<typeof queryEntries>>['entries'][number]
export function entryUrl(entry: Item) {
  if (entry.kind === 'trade') return `/trades/${entry.id}`
  if (entry.kind === 'valuation') return `/valuations/${entry.id}`
  if (entry.transfer_id) return `/transfers/${entry.transfer_id}`
  return `/transactions/${entry.id}`
}

export function TransactionsTable({ entries, selectable }: { entries: Item[]; selectable?: boolean }) {
  if (!entries.length) return <Empty>No transactions yet.</Empty>
  return <div class="overflow-x-auto"><table class="table">
    <thead><tr>{selectable && <th scope="col">Select</th>}<th scope="col">Transaction</th><th scope="col">Date</th>
      <th scope="col">Account</th><th scope="col">Category</th><th scope="col" class="text-right">Amount</th></tr></thead>
    <tbody>{entries.map((entry) => <tr>
      {selectable && <td>{entry.kind === 'transaction' && <input type="checkbox" name="ids" value={entry.id} aria-label={`Select ${entry.name}`} />}</td>}
      <td><a class="link" href={entryUrl(entry)}>{entry.name}</a>{entry.merchant_name && <p class="text-xs text-secondary">{entry.merchant_name}</p>}</td>
      <td class="whitespace-nowrap">{displayDate(entry.date)}</td><td>{entry.account_name}</td>
      <td>{entry.category_name ?? (entry.kind === 'transfer' ? 'Transfer' : entry.kind === 'trade' ? 'Investment' : '—')}</td>
      <td class="whitespace-nowrap text-right tabular-nums">{entry.kind === 'valuation' ? formatMoney(entry.amount, entry.currency) : flowMoney(entry.amount, entry.currency)}</td>
    </tr>)}</tbody>
  </table></div>
}

export function Pagination({ info, path, query }: { info: { page: number; total_pages: number; total_count: number }; path: string; query: Record<string, string> }) {
  if (info.total_pages <= 1) return null
  const link = (page: number) => path + '?' + new URLSearchParams({ ...query, page: String(page) }).toString()
  return <div class="mt-4 flex items-center justify-end gap-3 text-sm">
    {info.page > 1 && <a class="link" href={link(info.page - 1)}>Previous</a>}
    <span>Trang {info.page} / {info.total_pages}</span>
    {info.page < info.total_pages && <a class="link" href={link(info.page + 1)}>Trang sau</a>}
  </div>
}

