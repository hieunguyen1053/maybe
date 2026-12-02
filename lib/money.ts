import { Decimal } from 'decimal.js'
import { currencies } from '../app/models/currencies.generated'
import { InputError } from '../app/models/application_record'

export const Money = Decimal.clone({ precision: 48, rounding: Decimal.ROUND_HALF_UP })
export const maxAmount = new Money('999999999999999.9999')
const amountOffset = 10n ** 19n

export function decimalPrefix(value:string) {
  return /^[+-]?(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:e[+-]?\d(?:_?\d)*)?/i.exec(value.trim())?.[0].replaceAll('_','')
}

export function decimal(value: unknown, label = 'Amount', scale = 4) {
  const raw = typeof value === 'number' ? String(value) : value
  if (typeof raw !== 'string' || raw.length > 50 || !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw.trim()))
    throw new InputError(`${label} is invalid. Use a period for decimals.`)
  const amount = new Money(raw.trim())
  if (!amount.isFinite() || amount.abs().gt(maxAmount))
    throw new InputError(`${label} is outside the supported range.`)
  return amount.toDecimalPlaces(scale)
}

export function optionalDecimal(value:unknown,label:string) {
  return value===undefined || value===null || (typeof value==='string' && !value.trim()) ? null : decimal(value,label)
}

export function amountKey(value: string) {
  const scaled = BigInt(new Money(value).times(10000).toFixed(0))
  return (amountOffset + scaled).toString().padStart(20, '0')
}

export function currency(value: unknown = 'VND') {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : ''
  if (!currencies[code.toLowerCase() as keyof typeof currencies]) throw new InputError('Unknown currency.')
  return code
}

type CurrencyData = {
  name: string; priority: number; iso_code: string; iso_numeric: string; html_code: string; symbol: string
  minor_unit: string | null; minor_unit_conversion: number | null; smallest_denomination: number | null
  separator: string; delimiter: string; default_format: string; default_precision: number
}

export function currencyData(value: unknown = 'VND'): CurrencyData {
  const code=currency(value)
  return currencies[code.toLowerCase() as keyof typeof currencies] as CurrencyData
}

export function currencyStep(value:unknown='VND') {
  const data=currencyData(value)
  return 1 / 10 ** data.default_precision
}

export function currencyOptions(labelStyle:'code'|'name'='code') {
  return Object.values(currencies as unknown as Record<string,CurrencyData>)
    .sort((a,b)=>a.priority-b.priority || a.name.localeCompare(b.name))
    .map(({iso_code,name})=>({value:iso_code,label:labelStyle==='name'?`${name} (${iso_code})`:`${iso_code} · ${name}`}))
}

export function formatMoney(value: string | Decimal, code = 'VND', { precision }: { precision?: number } = {}) {
  const number = new Money(value)
  const data=currencyData(code)
  const amount=number.abs().toFixed(precision ?? data.default_precision)
  const [integer,fraction]=amount.split('.')
  const grouped=integer.replace(/\B(?=(\d{3})+(?!\d))/g,data.delimiter)
  const numeric=fraction === undefined ? grouped : grouped+data.separator+fraction
  const unit=data.symbol === '$' && data.iso_code !== 'USD' ? data.iso_code.slice(0,2)+data.symbol : data.symbol
  const formatted=data.default_format.replace('%u',unit).replace('%n',numeric)
  return number.isNegative() ? '-'+formatted : formatted
}
