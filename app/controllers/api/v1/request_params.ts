import { Money } from '../../../../lib/money'
import { date, InputError, pageParams } from '../../../models/application_record'

function integerPrefix(value?:string) {
  const prefix = /^[+-]?\d(?:_?\d)*/.exec(value?.trim()??'')?.[0]
  return prefix?.replaceAll('_','')??'0'
}

export function apiPageParams(query:Record<string,string>) {
  return pageParams({page:integerPrefix(query.page),per_page:integerPrefix(query.per_page)})
}

export function blankApiValue(value:unknown) {
  return value===null || value===undefined || value===false ||
    (typeof value==='string' && !value.trim()) || (Array.isArray(value) && !value.length)
}

export function apiAmount(value:unknown) {
  if (blankApiValue(value)) return new Money(0)
  if (typeof value!=='number' && typeof value!=='string') throw new InputError('Amount is invalid.')
  const prefix = typeof value==='string'
    ? /^[+-]?(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:e[+-]?\d(?:_?\d)*)?/i.exec(value.trim())?.[0]
    : undefined
  const amount = typeof value==='number'?value:Number(prefix?.replaceAll('_','')??0)
  if (!Number.isFinite(amount)) throw new InputError('Amount is outside the supported range.')
  return new Money(amount)
}

const months = ['january','february','march','april','may','june','july','august','september','october','november','december']

export function apiDate(value:unknown) {
  if (typeof value!=='string') return undefined
  const raw = value.trim()
  const yearFirst = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?:[T ]\d{2}:\d{2}.*)?$/i.exec(raw)
  const dayFirst = /^(\d{1,2})([-/.])(\d{1,2})\2(\d{4})$/.exec(raw)
  let year:string, month:string, day:string
  if (yearFirst) [,year,,month,day] = yearFirst
  else if (dayFirst) [,day,,month,year] = dayFirst
  else {
    const namedDay = /^(\d{1,2})[ -]([a-z]+)[ ,\-]+(\d{4})$/i.exec(raw)
    const namedMonth = /^([a-z]+)[ -](\d{1,2})[ ,\-]+(\d{4})$/i.exec(raw)
    if (!namedDay && !namedMonth) return undefined
    const word = (namedDay?.[2]??namedMonth![1]).toLowerCase()
    const index = months.findIndex((name)=>word===name||word===name.slice(0,3))
    if (index<0) return undefined
    month = String(index+1)
    day = namedDay?.[1]??namedMonth![2]
    year = namedDay?.[3]??namedMonth![3]
  }
  try { return date(`${year}-${month.padStart(2,'0')}-${day.padStart(2,'0')}`) } catch { return undefined }
}
