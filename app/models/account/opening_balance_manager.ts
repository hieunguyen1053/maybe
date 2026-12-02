import type { Entry } from '../ledger'
import { shiftDate } from '../period'

export function resolveOpeningBalance(entries: readonly Pick<Entry,'valuation_type'|'kind'|'date'|'amount'>[], fallbackDate: string) {
  const anchor = entries.find((entry) => entry.valuation_type === 'opening_anchor')
  if (anchor) return { date: anchor.date, amount: anchor.amount }

  const firstValuation = entries.find((entry) => entry.kind === 'valuation')?.date
  const firstFlow = entries.find((entry) => entry.kind !== 'valuation')?.date
  const beforeFirstFlow = firstFlow ? shiftDate(firstFlow, -1) : undefined
  const date = firstValuation && beforeFirstFlow
    ? (firstValuation < beforeFirstFlow ? firstValuation : beforeFirstFlow)
    : firstValuation ?? beforeFirstFlow ?? fallbackDate

  return { date, amount: '0' }
}
