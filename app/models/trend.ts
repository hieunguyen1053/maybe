import { formatMoney, Money } from '../../lib/money'

export function moneyTrend(current: string, previous: string, currency: string, favorableDirection: 'up' | 'down' = 'up') {
  const change = new Money(current).minus(previous)
  const base = new Money(previous)
  const icon: 'minus' | 'arrow-up' | 'arrow-down' = change.isZero() ? 'minus' : change.gt(0) ? 'arrow-up' : 'arrow-down'
  const money = (amount: string) => ({ amount, currency, formatted:formatMoney(amount, currency) })
  return {
    current:money(current), previous:money(previous), value:money(change.toFixed()), icon,
    color:change.isZero() ? 'var(--color-gray)' : change.gt(0) === (favorableDirection === 'up')
      ? 'var(--color-success)' : 'var(--color-destructive)',
    percent_formatted:base.isZero() ? (change.isZero() ? '0.0%' : '＋∞') : change.div(base).times(100).toFixed(1) + '%',
  }
}
