const scalarFilters = new Set(['start_date', 'end_date', 'search', 'amount', 'amount_operator', 'active_accounts_only'])
const arrayFilters = new Set(['accounts', 'account_ids', 'categories', 'merchants', 'types', 'tags'])

export type TransactionPage = { q: Record<string, string | string[]>; page?: string; per_page?: string }

export function transactionPageFromParams(params: URLSearchParams): TransactionPage {
  const q: TransactionPage['q'] = {}
  for (const [key, value] of params) {
    const filter = /^q\[([a-z_]+)\](\[\])?$/.exec(key)
    if (!filter || !value.trim()) continue
    const [, name, array] = filter
    if (array && arrayFilters.has(name)) {
      const matching = q[name]
      if (Array.isArray(matching)) matching.push(value)
      else q[name] = [value]
    } else if (!array && scalarFilters.has(name)) {
      q[name] = value
    }
  }
  if (!q.amount) delete q.amount_operator
  return { q, page: params.get('page')?.trim() || undefined, per_page: params.get('per_page')?.trim() || undefined }
}

export function transactionPageParams({ q, page, per_page }: TransactionPage) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(q)) {
    if (Array.isArray(value)) {
      for (const item of value) params.append(`q[${key}][]`, item)
    } else {
      params.set(`q[${key}]`, value)
    }
  }
  if (page) params.set('page', page)
  if (per_page) params.set('per_page', per_page)
  return params
}
