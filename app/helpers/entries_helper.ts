import { formatMoney, Money } from '../../lib/money'

type GroupedEntry = { id: string; date: string; amount: string; currency: string; transfer_id: string | null; inflow_entry_id: string | null }

export function entriesByDate<T extends GroupedEntry>(entries: T[]) {
  const byTransfer = new Map<string | null, T[]>()
  for (const entry of entries) {
    const group = byTransfer.get(entry.transfer_id) ?? []
    group.push(entry)
    byTransfer.set(entry.transfer_id, group)
  }

  const byDate = new Map<string, T[]>()
  for (const [transferId, group] of byTransfer) {
    for (const entry of group) {
      if (transferId && group.length > 1 && (entry.inflow_entry_id ? entry.inflow_entry_id === entry.id : entry.amount.startsWith('-'))) continue
      const day = byDate.get(entry.date) ?? []
      day.push(entry)
      byDate.set(entry.date, day)
    }
  }
  return [...byDate].sort(([a], [b]) => b.localeCompare(a))
}

export function entryTotalsByCurrency(entries: Pick<GroupedEntry, 'amount' | 'currency'>[],locale='en') {
  const totals = new Map<string, InstanceType<typeof Money>>()
  for (const entry of entries) {
    totals.set(entry.currency, (totals.get(entry.currency) ?? new Money(0)).minus(entry.amount))
  }
  return [...totals].map(([currency, value]) => formatMoney(value, currency,{locale})).join(' | ')
}
