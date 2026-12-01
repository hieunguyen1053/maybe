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

export function today() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts()
  return ['year', 'month', 'day'].map((name) => parts.find((part) => part.type === name)?.value).join('-')
}

export function date(value: unknown) {
  const day = required(value, 'Date', 10)
  const parsed = new Date(day + 'T00:00:00Z')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day)
    throw new InputError('Enter a valid date in YYYY-MM-DD format.')
  return day
}

export function pageParams(query: Record<string, string>, fallback = 25) {
  const page = Number(query.page)
  const perPage = Number(query.per_page)
  return {
    page: Number.isSafeInteger(page) && page > 0 && page < 1_000_000 ? page : 1,
    perPage: Number.isInteger(perPage) && perPage >= 1 && perPage <= 100 ? perPage : fallback,
  }
}

export function pagination(page: number, perPage: number, count: number) {
  return { page, per_page: perPage, total_count: count, total_pages: Math.max(1, Math.ceil(count / perPage)) }
}
