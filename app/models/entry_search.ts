import { amountKey, decimalPrefix, maxAmount, Money } from '../../lib/money'
import { InputError } from './application_record'

export function railsNumericAmount(value:unknown) {
  if (value===undefined || value===null || value===false || (Array.isArray(value) && !value.length)) return new Money(0)
  if (typeof value!=='number' && typeof value!=='string') throw new InputError('Amount is invalid.')
  const amount = typeof value==='number'?value:Number(decimalPrefix(value)??0)
  if (!Number.isFinite(amount)) throw new InputError('Amount is outside the supported range.')
  return new Money(amount)
}

export function entryAmountFilter(amount:string|undefined,operator:string|undefined) {
  if (!amount?.trim() || !['equal','less','greater'].includes(operator??'')) return
  const target = railsNumericAmount(amount).abs()
  if (operator==='equal') {
    const minimum = Money.max(target.minus('0.01'),0).toDecimalPlaces(4,Money.ROUND_CEIL)
    const maximum = Money.min(target.plus('0.01'),maxAmount).toDecimalPlaces(4,Money.ROUND_FLOOR)
    if (minimum.gt(maximum)) return {clause:'0=1',values:[]}
    return {clause:'((e.amount_key BETWEEN ? AND ?) OR (e.amount_key BETWEEN ? AND ?))',
      values:[amountKey(minimum.toFixed()),amountKey(maximum.toFixed()),amountKey(maximum.neg().toFixed()),amountKey(minimum.neg().toFixed())]}
  }
  if (operator==='greater') {
    if (target.gte(maxAmount)) return {clause:'0=1',values:[]}
    const boundary = target.toDecimalPlaces(4,Money.ROUND_FLOOR)
    return {clause:'(e.amount_key > ? OR e.amount_key < ?)',values:[amountKey(boundary.toFixed()),amountKey(boundary.neg().toFixed())]}
  }
  if (target.gt(maxAmount)) return
  const boundary = target.toDecimalPlaces(4,Money.ROUND_CEIL)
  return {clause:'(e.amount_key < ? AND e.amount_key > ?)',values:[amountKey(boundary.toFixed()),amountKey(boundary.neg().toFixed())]}
}
