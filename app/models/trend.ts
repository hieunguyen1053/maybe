import { formatMoney, Money } from '../../lib/money'

function railsFloatRound(value:number,precision:number) {
  const factor=10**precision
  return Math.sign(value)*Math.floor(Math.abs(value)*factor+0.5)/factor
}

export function moneyTrend(current: string, previous: string, currency: string, favorableDirection: 'up' | 'down' = 'up',locale?:string) {
  const change = new Money(current).minus(previous)
  const base = new Money(previous)
  const icon: 'minus' | 'arrow-up' | 'arrow-down' = change.isZero() ? 'minus' : change.gt(0) ? 'arrow-up' : 'arrow-down'
  const percent = base.isZero() ? change.isZero()?0:null : railsFloatRound(change.toNumber()/base.toNumber()*100,1)
  const money = (amount: string) => ({ amount, currency, formatted:formatMoney(amount, currency,{locale}) })
  return {
    current:money(current), previous:money(previous), value:money(change.toFixed()), icon,
    color:change.isZero() ? 'var(--color-gray)' : change.gt(0) === (favorableDirection === 'up')
      ? 'var(--color-success)' : 'var(--color-destructive)',
    percent,
    percent_formatted:percent===null?'＋∞':percent.toFixed(1)+'%',
  }
}
