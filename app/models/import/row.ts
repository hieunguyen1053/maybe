import type { ImportKind } from '../../jobs/application_job'
import { InputError } from '../application_record'
import { Money, maxAmount } from '../../../lib/money'
import { stripCsvCell, type CsvCell } from './csv'

export type DraftRow = { position: number; cells: string; edits: string }
export const importNumberFormats = ['1,234.56','1.234,56','1 234,56','1,234'] as const

export function validImportNumberFormat(value:unknown): value is typeof importNumberFormats[number] {
  return typeof value==='string'&&(importNumberFormats as readonly string[]).includes(value)
}

export function importColumnKeys(kind: ImportKind, accountId: string | null): string[] {
  if (kind === 'accounts') return ['entity_type','name','amount','currency']
  if (kind === 'mint') return ['date','amount','name','currency','category','tags','account','notes']
  const fields = kind === 'trades' ? ['date','ticker','exchange_operating_mic','currency','qty','price','name']
    : ['date','amount','name','currency','category','tags','notes']
  return accountId ? fields : ['account', ...fields]
}

export function sanitizeImportNumber(raw:string,format:string) {
  if(!validImportNumberFormat(format)) return ''
  const normalized = format==='1 234,56'
    ? raw.replace(/[ \t\n\v\f\r]+/g,'').replaceAll(',','.')
    : format==='1.234,56' ? raw.replace(/[^\d,.-]/g,'').replaceAll('.','').replaceAll(',','.')
    : format==='1,234' ? raw.replace(/[^\d-]/g,'')
    : raw.replace(/[^\d.-]/g,'')
  return /^-?\d+\.?\d*$/.test(normalized) ? normalized : ''
}

const numericPattern=/^[+-]?(?:\d(?:_?\d)*(?:\.\d(?:_?\d)*)?|\.\d(?:_?\d)*)(?:e[+-]?\d(?:_?\d)*)?$/i

export function importDecimal(value:unknown,label='Amount',scale=4) {
  const raw=typeof value==='number'?String(value):value
  if(typeof raw!=='string'||raw.length>400_000||!numericPattern.test(raw.trim()))
    throw new InputError(`${label} is invalid. Use a period for decimals.`)
  const amount=new Money(raw.trim().replaceAll('_',''))
  if(!amount.isFinite()||amount.abs().gt(maxAmount)) throw new InputError(`${label} is outside the supported range.`)
  return amount.toDecimalPlaces(scale)
}

export function importRowValues(row: DraftRow, kind: ImportKind, mapping: Record<string, unknown>, numberFormat: string, defaultCurrency: string) {
  const cells = JSON.parse(row.cells) as CsvCell[]
  const upload = mapping.__upload as {preserveEmptyCells?:boolean}|undefined
  const preserveEmptyCells = upload?.preserveEmptyCells===true
  const values: Record<string, string> = Object.fromEntries(Object.entries(mapping).flatMap(([field, index]) =>
    typeof index === 'number' ? [[field,stripCsvCell(cells[index]??'')]] : []))
  const missing = (field:string)=>{
    const index=mapping[field]
    return preserveEmptyCells?typeof index!=='number'||cells[index]==null:!values[field]
  }
  if (missing('currency')) values.currency=defaultCurrency
  if ((kind!=='accounts' || preserveEmptyCells) && missing('name')) values.name='Imported item'
  for (const key of ['amount','price','qty']) {
    const raw = values[key]
    if (!raw) continue
    const normalized = sanitizeImportNumber(raw,numberFormat)
    values[key] = normalized && kind === 'mint' && key === 'amount' && values.entity_type !== 'credit'
      ? normalized.startsWith('-') ? normalized.slice(1) : '-' + normalized
      : normalized
  }
  const edits = JSON.parse(row.edits ?? '{}') as Record<string,string>
  return { ...values, ...edits }
}
