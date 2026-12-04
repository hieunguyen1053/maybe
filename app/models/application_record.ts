type Value = string | number | null | ArrayBuffer | Uint8Array

export function sql(db: D1Database, query: string, ...values: Value[]) {
  return db.prepare(query).bind(...values)
}

export async function rows<T>(db: D1Database, query: string, ...values: Value[]) {
  return (await sql(db, query, ...values).all<T>()).results
}

export function first<T>(db: D1Database, query: string, ...values: Value[]) {
  return sql(db, query, ...values).first<T>()
}

export function touchLedger(db: D1Database) {
  return sql(db, 'UPDATE ledger_revision SET revision = revision + 1 WHERE id = 1')
}

export class InputError extends Error {
  constructor(message: string, readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 503 = 422) {
    super(message)
  }
}

export function required(value: unknown, label: string, max = 240) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    throw new InputError(`${label} must be between 1 and ${max} characters.`)
  return value.trim()
}

export function optional(value: unknown, label: string, max = 240) {
  return value === undefined || value === null || value === '' ? null : required(value, label, max)
}

export function storedInteger(value: string, label: string) {
  const integer = Number.parseInt(value.replace(/(?<=\d)_(?=\d)/g,''),10)
  // ActiveRecord's integer type uses String#to_i for nonblank form values.
  if (Number.isNaN(integer)) return '0'
  if (integer < -2147483648 || integer > 2147483647) throw new InputError(`${label} is outside the supported range.`)
  return String(integer)
}

export function optionalStoredInteger(value:unknown,label:string) {
  if(value===undefined||value===null||value==='') return null
  if(typeof value!=='string') throw new InputError(`${label} is invalid.`)
  const trimmed=value.trim()
  return trimmed?storedInteger(trimmed,label):null
}

export const defaultTimeZone='Asia/Ho_Chi_Minh'

export function today(timeZone=defaultTimeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts()
  return ['year', 'month', 'day'].map((name) => parts.find((part) => part.type === name)?.value).join('-')
}

export async function familyTimeZone(db:D1Database) {
  const preference=await first<{timezone:string}>(db,'SELECT timezone FROM family_preferences WHERE id=1')
  return preference?.timezone||defaultTimeZone
}

export async function familyToday(db:D1Database) {
  return today(await familyTimeZone(db))
}

export async function familyCurrency(db: D1Database) {
  const preference = await first<{ currency: string }>(db, 'SELECT currency FROM family_preferences WHERE id=1')
  return preference?.currency ?? 'VND'
}

export function minimumEntryDate(timeZone=defaultTimeZone) {
  const [year, month, day] = today(timeZone).split('-').map(Number)
  const supportedYear = year - 30
  const supportedDay = Math.min(day, new Date(Date.UTC(supportedYear, month, 0)).getUTCDate())
  return `${supportedYear}-${String(month).padStart(2, '0')}-${String(supportedDay).padStart(2, '0')}`
}

export function date(value: unknown) {
  const day = required(value, 'Date', 10)
  const parsed = new Date(day + 'T00:00:00Z')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day)
    throw new InputError('Enter a valid date in YYYY-MM-DD format.')
  return day
}

export function entryDate(value: unknown,timeZone=defaultTimeZone) {
  const day = date(value)
  const minimum = minimumEntryDate(timeZone)
  if (day <= minimum) throw new InputError(`Date must be greater than ${minimum}.`)
  return day
}

export function iso8601Seconds(timestamp: string) {
  return new Date(timestamp).toISOString().replace(/\.\d{3}Z$/, 'Z')
}

export function pageParams(query: Record<string, string>, fallback = 25) {
  const page = Number(query.page)
  const perPage = Number(query.per_page)
  return {
    page: Number.isInteger(page) && page > 0 ? Math.min(page, Number.MAX_SAFE_INTEGER) : 1,
    perPage: Number.isInteger(perPage) && perPage >= 1 && perPage <= 100 ? perPage : fallback,
  }
}

export function pagination(page: number, perPage: number, count: number) {
  return { page, per_page: perPage, total_count: count, total_pages: Math.max(1, Math.ceil(count / perPage)) }
}
