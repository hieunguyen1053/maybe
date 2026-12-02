import type { ImportKind } from '../../jobs/application_job'

export type DraftRow = { position: number; cells: string; edits: string }

export function importColumnKeys(kind: ImportKind, accountId: string | null): string[] {
  if (kind === 'accounts') return ['entity_type','name','amount','currency']
  if (kind === 'mint') return ['date','amount','name','currency','category','tags','account','notes']
  const fields = kind === 'trades' ? ['date','ticker','exchange_operating_mic','currency','qty','price','name']
    : ['date','amount','name','currency','category','tags','notes']
  return accountId ? fields : ['account', ...fields]
}

export function importRowValues(row: DraftRow, kind: ImportKind, mapping: Record<string, unknown>, numberFormat: string, defaultCurrency: string) {
  const cells = JSON.parse(row.cells) as string[]
  const values: Record<string, string> = Object.fromEntries(Object.entries(mapping).flatMap(([field, index]) =>
    typeof index === 'number' ? [[field,cells[index]?.trim() ?? '']] : []))
  values.currency ||= defaultCurrency
  if (kind !== 'accounts') values.name ||= 'Imported item'
  for (const key of ['amount','price','qty']) {
    const raw = values[key]
    if (!raw) continue
    const cleaned = raw.replace(/[^\d,.-]/g,'')
    const normalized = numberFormat === '1.234,56' ? cleaned.replaceAll('.','').replace(',','.')
      : numberFormat === '1 234,56' ? cleaned.replaceAll(',','.')
      : numberFormat === '1,234' ? cleaned.replaceAll('.','').replaceAll(',','')
      : cleaned.replaceAll(',','')
    if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(normalized)) continue
    values[key] = kind === 'mint' && key === 'amount' && values.entity_type !== 'credit'
      ? normalized.startsWith('-') ? normalized.slice(1) : '-' + normalized
      : normalized
  }
  const edits = JSON.parse(row.edits ?? '{}') as Record<string,string>
  return { ...values, ...edits }
}
