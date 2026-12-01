import { date, first, InputError, optional, pageParams, pagination, required, rows, sql, today, touchLedger } from './application_record'
import { amountKey, currency, decimal, formatMoney, Money } from '../../lib/money'

export const accountTypes = {
  depository: 'Depository',
  investment: 'Investment',
  crypto: 'Crypto',
  property: 'Property',
  vehicle: 'Vehicle',
  other_asset: 'Other Asset',
  credit_card: 'Credit Card',
  loan: 'Loan',
  other_liability: 'Other Liability',
} as const
type AccountType = keyof typeof accountTypes
type Input = Record<string, unknown>
export type Account = {
  id: string; name: string; type: AccountType; classification: 'asset' | 'liability'; currency: string
  opening_date: string; opening_balance: string; notes: string; active: number
  status: 'active' | 'draft' | 'disabled' | 'pending_deletion'
  deletion_status: 'active' | 'pending_deletion'
  subtype?: string | null; details?: string; import_id?:string|null; current_anchor_balance?: string | null; current_anchor_date?: string | null
}
export type Category = { id: string; name: string; classification: 'income' | 'expense'; color: string; icon: string; parent_id: string | null }
export type Tag = { id: string; name: string; color: string }
export type Merchant = { id: string; name: string; color?: string | null }
export type Entry = {
  id: string; account_id: string; kind: 'transaction' | 'trade' | 'transfer' | 'valuation'; date: string; name: string
  amount: string; currency: string; notes: string | null; category_id: string | null; merchant_id: string | null
  transfer_id: string | null; security_id: string | null; quantity: string | null; price: string | null; excluded: number
  category_locked: number; merchant_locked: number; created_at: string; updated_at: string; import_id: string | null
  valuation_type?:'reconciliation'|'opening_anchor'|'current_anchor'|null
}
type Detail = Entry & {
  account_name: string; account_type: AccountType; category_name: string | null; category_classification: string | null
  category_color: string | null; category_icon: string | null; merchant_name: string | null; tags_json: string
  other_id: string | null; other_name: string | null; other_type: string | null; other_currency: string | null; other_amount:string|null
  ticker: string | null
}

export function allAccounts(db: D1Database) {
  return rows<Account>(db, 'SELECT * FROM visible_accounts ORDER BY active DESC, name COLLATE NOCASE')
}

export function pendingDeletionAccounts(db: D1Database) {
  return rows<Account>(db, `SELECT a.* FROM accounts a LEFT JOIN imports i ON i.id = a.import_id
    WHERE a.deletion_status = 'pending_deletion' AND (a.import_id IS NULL OR i.status = 'complete')
    ORDER BY a.name COLLATE NOCASE`)
}

export async function getAccount(db: D1Database, id: unknown) {
  const account = await first<Account>(db, 'SELECT * FROM visible_accounts WHERE id = ?', required(id, 'Account', 64))
  if (!account) throw new InputError('Account not found.', 404)
  return account
}

export function accountInput(body: Input, current?: Account) {
  const name = required(body.name ?? current?.name, 'Account name')
  const type = required(body.type ?? current?.type ?? 'depository', 'Account type', 40)
  if (!Object.hasOwn(accountTypes, type)) throw new InputError('Account type is invalid.')
  const classification = ['credit_card', 'loan', 'other_liability'].includes(type) ? 'liability' : 'asset'
  const code = currency(body.currency || current?.currency || 'VND')
  const openingBalance = decimal(body.opening_balance ?? current?.opening_balance ?? '0').toFixed()
  const openingDate = body.opening_date ? date(body.opening_date) : current?.opening_date ?? '1900-01-01'
  const notes = optional(body.notes ?? current?.notes, 'Notes', 4096) ?? ''
  const active = body.active === undefined ? current?.active ?? 1 : Number(body.active === '1' || body.active === true || body.active === 1)
  return { name, type, classification, currency: code, openingBalance, openingDate, notes, active }
}

export function insertAccount(db: D1Database, id: string, data: ReturnType<typeof accountInput>, importId: string | null = null) {
  return sql(db, `INSERT INTO accounts(id,name,type,classification,currency,opening_balance,opening_date,notes,active,status,import_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`, id, data.name, data.type, data.classification, data.currency,
  data.openingBalance, data.openingDate, data.notes, data.active, data.active ? 'active' : 'disabled', importId)
}

function openingAnchorName(type:string) {
  if(type==='property'||type==='vehicle') return 'Original purchase price'
  if(type==='loan') return 'Original principal'
  if(['investment','crypto','other_asset'].includes(type)) return 'Opening account value'
  return 'Opening balance'
}

export function openingAnchorStatement(db:D1Database,id:string,data:ReturnType<typeof accountInput>,importId:string|null=null) {
  return insertEntry(db,id+':opening',{accountId:id,date:data.openingDate,name:openingAnchorName(data.type),amount:data.openingBalance,
    currency:data.currency,kind:'valuation',importId,valuationType:'opening_anchor'})
}

export async function saveAccount(db: D1Database, input: Input, id?: string) {
  const current = id ? await getAccount(db, id) : undefined
  const data = accountInput(input, current)
  id ??= crypto.randomUUID()
  if (current && data.currency !== current.currency &&
      await first(db, 'SELECT id FROM entries WHERE account_id = ? LIMIT 1', id))
    throw new InputError('The currency cannot be changed after an account has transactions.')
  const query = current
    ? sql(db, `UPDATE accounts SET name=?,type=?,classification=?,currency=?,opening_balance=?,opening_date=?,notes=?,active=?,status=? WHERE id=?`,
      data.name, data.type, data.classification, data.currency, data.openingBalance, data.openingDate, data.notes, data.active,
      Object.hasOwn(input,'active') ? data.active ? 'active' : current.status === 'draft' ? 'draft' : 'disabled' : current.status, id)
    : insertAccount(db, id, data)
  const statements:[D1PreparedStatement,...D1PreparedStatement[]]=[query]
  if(!current) statements.push(openingAnchorStatement(db,id,data))
  else if(data.openingBalance!==current.opening_balance || data.openingDate!==current.opening_date) {
    const anchor=await first<{id:string}>(db,"SELECT id FROM entries WHERE account_id=? AND kind='valuation' AND valuation_type='opening_anchor' ORDER BY date LIMIT 1",id)
    if(anchor) statements.push(sql(db,`UPDATE entries SET date=?,name=?,amount=?,amount_key=?,currency=?,updated_at=? WHERE id=?`,
      data.openingDate,openingAnchorName(data.type),data.openingBalance,amountKey(data.openingBalance),data.currency,new Date().toISOString(),anchor.id))
    else statements.push(openingAnchorStatement(db,id,data,current.import_id??null))
  }
  await db.batch([...statements, touchLedger(db)])
  return id
}

export async function destroyAccount(db: D1Database, id: string) {
  const pending = await first<{ id: string }>(db,
    "SELECT id FROM accounts WHERE id = ? AND deletion_status = 'pending_deletion'", id)
  if (!pending) return
  const importDependent = await first(db, `SELECT i.id FROM imports i
    WHERE i.account_id = ? AND i.status IN ('processing','reverting') LIMIT 1`, id)
  if (importDependent) throw new InputError('This account has an import in progress.', 409)
  await db.batch([
    sql(db, 'DELETE FROM transfers WHERE id IN (SELECT transfer_id FROM entries WHERE account_id = ?)', id),
    sql(db, 'DELETE FROM accounts WHERE id = ?', id),
    touchLedger(db),
  ])
}

export function choices(db: D1Database) {
  return Promise.all([
    allAccounts(db),
    rows<Category>(db, 'SELECT * FROM categories ORDER BY classification, name COLLATE NOCASE'),
    rows<Tag>(db, 'SELECT * FROM tags ORDER BY name COLLATE NOCASE'),
    rows<Merchant>(db, 'SELECT * FROM merchants ORDER BY name COLLATE NOCASE'),
  ]).then(([accounts, categories, tags, merchants]) => ({ accounts, categories, tags, merchants }))
}

export function identifiers(value: unknown) {
  const items = Array.isArray(value) ? value : value === undefined || value === null || value === '' ? [] : [value]
  if (items.length > 25) throw new InputError('Select no more than 25 items.')
  return [...new Set(items.map((id) => required(id, 'ID', 64)))]
}

export async function signedEntryInput(db: D1Database, body: Input, previous?: Entry) {
  const account = await getAccount(db, body.account_id ?? previous?.account_id)
  const name = required(body.name ?? body.description ?? previous?.name, 'Transaction name')
  const day = date(body.date ?? previous?.date ?? today())
  let amount = decimal(body.amount ?? previous?.amount)
  if (body.nature === 'income' || body.nature === 'inflow') amount = amount.abs().negated()
  if (body.nature === 'expense' || body.nature === 'outflow') amount = amount.abs()
  const code = currency(body.currency || previous?.currency || account.currency)
  const notes = optional(body.notes ?? previous?.notes, 'Notes', 4096)
  const category = body.category_id === undefined ? previous?.category_id ?? null : optional(body.category_id, 'Category', 64)
  const merchant = body.merchant_id === undefined ? previous?.merchant_id ?? null : optional(body.merchant_id, 'Merchant', 64)
  const tags = body.tag_ids === undefined ? null : identifiers(body.tag_ids)
  const exclude = body.excluded === undefined ? previous?.excluded ?? 0 : Number(body.excluded === '1' || body.excluded === true)
  return { account, name, day, amount: amount.toFixed(), code, notes, category, merchant, tags, exclude }
}

type EntryData = {
  accountId: string; date: string; name: string; amount: string; currency: string
  notes?: string | null; category?: string | null; merchant?: string | null; kind?: Entry['kind']; transfer?: string
  security?: string; quantity?: string; price?: string; importId?: string|null; excluded?: number
  valuationType?:Entry['valuation_type']
}

export function insertEntry(db: D1Database, id: string, data: EntryData) {
  return sql(db, `INSERT INTO entries(id,account_id,kind,date,name,amount,amount_key,currency,notes,category_id,merchant_id,
      transfer_id,security_id,quantity,price,import_id,excluded,category_locked,merchant_locked,valuation_type)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
  id, data.accountId, data.kind ?? 'transaction', data.date, data.name, data.amount, amountKey(data.amount), data.currency,
  data.notes ?? null, data.category ?? null, data.merchant ?? null, data.transfer ?? null, data.security ?? null,
  data.quantity ?? null, data.price ?? null, data.importId ?? null, data.excluded ?? 0, Number(Boolean(data.category)), Number(Boolean(data.merchant)),data.valuationType ?? null)
}

function tagStatements(db: D1Database, id: string, tags: string[] | null) {
  if (!tags) return []
  return [
    sql(db, 'DELETE FROM entry_tags WHERE entry_id = ?', id),
    ...tags.map((tag) => sql(db, 'INSERT INTO entry_tags(entry_id,tag_id) VALUES (?,?)', id, tag)),
    sql(db, 'UPDATE entries SET tag_locked=1 WHERE id=?', id),
  ]
}

export async function getEntry(db: D1Database, id: string) {
  const entry = await first<Entry>(db, 'SELECT * FROM ledger WHERE id = ?', id)
  if (!entry) throw new InputError('Transaction not found', 404)
  return entry
}

export async function saveTransaction(db: D1Database, body: Input, id?: string) {
  const previous = id ? await getEntry(db, id) : undefined
  if (previous && previous.kind !== 'transaction') throw new InputError('Edit this entry from its transfer or investment page.', 409)
  const data = await signedEntryInput(db, body, previous)
  id ??= crypto.randomUUID()
  if (data.category && !await first(db, 'SELECT id FROM categories WHERE id = ?', data.category))
    throw new InputError('Category not found.')
  if (data.merchant && !await first(db, 'SELECT id FROM merchants WHERE id = ?', data.merchant))
    throw new InputError('Merchant not found.')
  if (data.tags?.length) {
    const valid = await first<{ count: number }>(db, 'SELECT COUNT(*) AS count FROM tags WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(data.tags))
    if (valid?.count !== data.tags.length) throw new InputError('One or more tags were not found.')
  }

  const write = previous
    ? sql(db, `UPDATE entries SET account_id=?,date=?,name=?,amount=?,amount_key=?,currency=?,notes=?,category_id=?,merchant_id=?,
      excluded=?,category_locked=?,merchant_locked=?,updated_at=? WHERE id=?`, data.account.id, data.day, data.name, data.amount,
    amountKey(data.amount), data.code, data.notes, data.category, data.merchant, data.exclude,
    body.category_id === undefined ? previous.category_locked : 1, body.merchant_id === undefined ? previous.merchant_locked : 1,
    new Date().toISOString(), id)
    : insertEntry(db, id, { accountId: data.account.id, date: data.day, name: data.name, amount: data.amount,
      currency: data.code, notes: data.notes, category: data.category, merchant: data.merchant, excluded: data.exclude })
  await db.batch([write, ...tagStatements(db, id, data.tags), touchLedger(db)])
  return id
}

export async function deleteEntry(db: D1Database, id: string) {
  const entry = await getEntry(db, id)
  const query = entry.transfer_id
    ? sql(db, 'DELETE FROM transfers WHERE id = ?', entry.transfer_id)
    : sql(db, 'DELETE FROM entries WHERE id = ?', id)
  await db.batch([query, touchLedger(db)])
}

export async function saveTransfer(db: D1Database, data: Input, existing?: string) {
  const [from, to] = await Promise.all([getAccount(db, data.from_account_id), getAccount(db, data.to_account_id)])
  if (from.id === to.id) throw new InputError('Select two different accounts.')
  const outflow = decimal(data.amount).abs()
  const day = date(data.date ?? today())
  let exchangeRate = new Money(1)
  if (from.currency !== to.currency) {
    const direct = await first<{rate:string}>(db,'SELECT rate FROM market_rates WHERE from_currency=? AND to_currency=? AND date=?',from.currency,to.currency,day)
    const reverse = direct ? undefined : await first<{rate:string}>(db,'SELECT rate FROM market_rates WHERE from_currency=? AND to_currency=? AND date=?',to.currency,from.currency,day)
    if (direct) exchangeRate = new Money(direct.rate)
    else if (reverse) exchangeRate = new Money(1).div(reverse.rate)
  }
  const inflow = outflow.times(exchangeRate)
  if (!outflow.gt(0) || !inflow.gt(0)) throw new InputError('Transfer amount must be greater than zero.')
  const paymentType = to.type === 'loan' ? 'loan_payment' : to.classification === 'liability' ? 'cc_payment' : 'funds_movement'
  const prefix = to.classification === 'liability' ? 'Payment' : 'Transfer'
  const outflowName = prefix + ' to ' + to.name
  const inflowName = prefix + ' from ' + from.name
  const id = existing ?? crypto.randomUUID()
  if (existing && !await first(db, 'SELECT id FROM transfers WHERE id = ?', existing))
    throw new InputError('Transfer not found.', 404)
  await db.batch([
    sql(db, "INSERT INTO transfers(id,name,date,status,source,payment_type) VALUES (?,?,?,'confirmed','manual',?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,date=excluded.date,status='confirmed',source='manual',payment_type=excluded.payment_type", id, outflowName, day, paymentType),
    sql(db, 'DELETE FROM entries WHERE transfer_id = ?', id),
    insertEntry(db, id + ':out', { accountId: from.id, date: day, name: outflowName, amount: outflow.toFixed(), currency: from.currency, transfer: id, kind: 'transfer' }),
    insertEntry(db, id + ':in', { accountId: to.id, date: day, name: inflowName, amount: inflow.negated().toFixed(), currency: to.currency, transfer: id, kind: 'transfer' }),
    touchLedger(db),
  ])
  return id
}

const detailSql = `SELECT e.*, a.name AS account_name, a.type AS account_type,
  c.name AS category_name, c.classification AS category_classification, c.color AS category_color, c.icon AS category_icon,
  m.name AS merchant_name, s.ticker,
  oa.id AS other_id, oa.name AS other_name, oa.type AS other_type, o.currency AS other_currency, o.amount AS other_amount,
  (SELECT json_group_array(json_object('id',t.id,'name',t.name,'color',t.color))
    FROM entry_tags et JOIN tags t ON t.id = et.tag_id WHERE et.entry_id = e.id) AS tags_json
  FROM ledger e JOIN visible_accounts a ON a.id = e.account_id
  LEFT JOIN categories c ON c.id = e.category_id LEFT JOIN merchants m ON m.id = e.merchant_id
  LEFT JOIN securities s ON s.id = e.security_id
  LEFT JOIN entries o ON o.transfer_id = e.transfer_id AND o.id != e.id
  LEFT JOIN accounts oa ON oa.id = o.account_id`

export async function transactionDetail(db: D1Database, id: string) {
  const result = await first<Detail>(db, detailSql + ' WHERE e.id = ?', id)
  if (!result) throw new InputError('Transaction not found', 404)
  return result
}

type Query = Record<string, string>
export async function queryEntries(db: D1Database, query: Query, arrays: Record<string, string[]> = {}, includeAll = false, options: { web?: boolean } = {}) {
  const { page, perPage } = pageParams(query)
  const where: string[] = []
  const args: string[] = []
  function condition(clause: string, item: string | undefined) {
    if (item !== undefined && item !== '') { where.push(clause); args.push(item) }
  }
  function inList(column: string, name: string) {
    const data = arrays[name] ?? (query[name] ? query[name].split(',') : [])
    if (data.length) condition(column + ' IN (SELECT value FROM json_each(?))', JSON.stringify(identifiers(data)))
  }

  if (!includeAll) where.push("e.kind IN ('transaction', 'transfer')")
  condition('e.account_id = ?', query.account_id)
  if (query.category_id === 'uncategorized') where.push('e.category_id IS NULL')
  else condition('e.category_id = ?', query.category_id)
  condition('e.merchant_id = ?', query.merchant_id)
  condition('e.date >= ?', query.start_date ? date(query.start_date) : '')
  condition('e.date <= ?', query.end_date ? date(query.end_date) : '')
  condition('e.amount_key >= ?', query.min_amount ? amountKey(decimal(query.min_amount).toFixed()) : '')
  condition('e.amount_key <= ?', query.max_amount ? amountKey(decimal(query.max_amount).toFixed()) : '')
  inList('e.account_id', 'account_ids')
  inList('e.category_id', 'category_ids')
  inList('e.merchant_id', 'merchant_ids')
  const tags = arrays.tag_ids ?? query.tag_ids?.split(',') ?? []
  if (tags.length) condition('EXISTS(SELECT 1 FROM entry_tags t WHERE t.entry_id = e.id AND t.tag_id IN (SELECT value FROM json_each(?)))', JSON.stringify(identifiers(tags)))
  if (query.type === 'income') where.push("e.amount_key < '10000000000000000000'")
  if (query.type === 'expense') where.push("e.amount_key > '10000000000000000000'")
  if (options.web) {
    where.push('a.active = 1')
    inList('a.name', 'accounts')
    inList('m.name', 'merchants')
    if (arrays.tags?.length) condition(`EXISTS(SELECT 1 FROM entry_tags et JOIN tags t ON t.id=et.tag_id
      WHERE et.entry_id=e.id AND t.name IN (SELECT value FROM json_each(?)))`, JSON.stringify(arrays.tags.slice(0,25)))
    if (arrays.categories?.length) {
      const names = arrays.categories.slice(0, 25)
      condition(`(c.name IN (SELECT value FROM json_each(?))${names.includes('Uncategorized') ? " OR (e.category_id IS NULL AND e.kind != 'transfer')" : ''})`, JSON.stringify(names))
    }
    const zero = '10000000000000000000'
    if (arrays.types?.length && arrays.types.length < 3) {
      const types = arrays.types
      const conditions = []
      if (types.includes('transfer')) conditions.push("e.kind = 'transfer'")
      if (types.includes('income')) conditions.push(`(e.kind != 'transfer' AND e.amount_key <= '${zero}')`)
      if (types.includes('expense')) conditions.push(`(e.kind != 'transfer' AND e.amount_key >= '${zero}')`)
      if (conditions.length) where.push('(' + conditions.join(' OR ') + ')')
    }
    if (query.amount && ['equal','greater','less'].includes(query.amount_operator)) {
      const value = decimal(query.amount).abs()
      if (query.amount_operator === 'equal') {
        const margin = new Money('0.01')
        const min = Money.max(value.minus(margin), 0).toFixed()
        const max = Money.min(value.plus(margin), '999999999999999.9999').toFixed()
        where.push('((e.amount_key BETWEEN ? AND ?) OR (e.amount_key BETWEEN ? AND ?))')
        args.push(amountKey(min), amountKey(max), amountKey(new Money(max).neg().toFixed()), amountKey(new Money(min).neg().toFixed()))
      } else if (query.amount_operator === 'greater') {
        where.push('(e.amount_key > ? OR e.amount_key < ?)')
        args.push(amountKey(value.toFixed()), amountKey(value.neg().toFixed()))
      } else {
        where.push('(e.amount_key < ? AND e.amount_key > ?)')
        args.push(amountKey(value.toFixed()), amountKey(value.neg().toFixed()))
      }
    }
  }
  if (query.search) {
    const search = '%' + query.search.slice(0, 200).replace(/[!%_]/g, '!$&') + '%'
    if (options.web) {
      where.push("e.name LIKE ? ESCAPE '!'")
      args.push(search)
    } else {
      where.push("(e.name LIKE ? ESCAPE '!' OR e.notes LIKE ? ESCAPE '!' OR m.name LIKE ? ESCAPE '!')")
      args.push(search, search, search)
    }
  }
  const filter = where.length ? ' WHERE ' + where.join(' AND ') : ''
  const results = await db.batch([
    sql(db, detailSql + filter + ' ORDER BY e.date DESC, e.created_at DESC, e.id LIMIT ? OFFSET ?', ...args, perPage, (page - 1) * perPage),
    sql(db, `SELECT COUNT(*) AS count FROM ledger e JOIN visible_accounts a ON a.id = e.account_id
      LEFT JOIN merchants m ON m.id = e.merchant_id LEFT JOIN categories c ON c.id=e.category_id` + filter, ...args),
    ...(options.web ? [sql(db, `SELECT e.amount, e.kind, e.transfer_id, r.rate, receiver.type AS receiving_type
      FROM ledger e JOIN visible_accounts a ON a.id=e.account_id LEFT JOIN merchants m ON m.id=e.merchant_id
      LEFT JOIN categories c ON c.id=e.category_id
      LEFT JOIN market_rates r ON r.date=e.date AND r.from_currency=e.currency AND r.to_currency='VND'
      LEFT JOIN entries inflow ON e.transfer_id = inflow.transfer_id AND inflow.amount_key < '10000000000000000000'
      LEFT JOIN accounts receiver ON receiver.id=inflow.account_id` + filter, ...args)] : []),
  ])
  let income = new Money(0)
  let expenses = new Money(0)
  for (const row of (results[2]?.results ?? []) as { amount: string; kind: string; rate: string | null; receiving_type: string | null }[]) {
    const money = new Money(row.amount).times(row.rate ?? 1)
    if (row.kind === 'transfer' && (row.receiving_type !== 'loan' || money.isNegative())) continue
    if (money.isNegative()) income = income.plus(money.abs())
    else expenses = expenses.plus(money)
  }
  return { entries: results[0].results as Detail[],
    pagination: pagination(page, perPage, Number((results[1].results[0] as { count?: number } | undefined)?.count ?? 0)),
    totals: { income: income.toFixed(0), expenses: expenses.toFixed(0) } }
}

export function serializeTransaction(e: Detail) {
  const tags = JSON.parse(e.tags_json) as Tag[]
  const transferAmount=e.amount.startsWith('-') ? new Money(e.amount).abs() : new Money(e.other_amount ?? e.amount).abs()
  const transferCurrency=e.amount.startsWith('-') ? e.currency : e.other_currency ?? e.currency
  return {
    id: e.id, date: e.date, amount: formatMoney(e.amount, e.currency), currency: e.currency, name: e.name,
    notes: e.notes, classification: new Money(e.amount).isNegative() ? 'income' : 'expense',
    account: { id: e.account_id, name: e.account_name, account_type: e.account_type },
    category: e.category_id ? { id: e.category_id, name: e.category_name, classification: e.category_classification, color: e.category_color, icon: e.category_icon } : null,
    merchant: e.merchant_id ? { id: e.merchant_id, name: e.merchant_name } : null,
    tags,
    transfer: e.transfer_id ? {
      id: e.transfer_id, amount: formatMoney(transferAmount, transferCurrency), currency: transferCurrency,
      other_account: { id: e.other_id, name: e.other_name, account_type: e.other_type },
    } : null,
    created_at: e.created_at, updated_at: e.updated_at,
  }
}

export async function bulkTransactions(db: D1Database, data: Input) {
  const ids = identifiers(data.ids)
  if (!ids.length) throw new InputError('Select at least one entry.')
  const list = JSON.stringify(ids)
  if (data.action === 'delete') {
    await db.batch([
      sql(db, 'DELETE FROM transfers WHERE id IN (SELECT transfer_id FROM ledger WHERE id IN (SELECT value FROM json_each(?)))', list),
      sql(db, "DELETE FROM entries WHERE kind = 'transaction' AND id IN (SELECT value FROM json_each(?))", list),
      touchLedger(db),
    ])
  } else {
    const update: string[] = []
    const values: (string | number | null)[] = []
    if (typeof data.date === 'string' && data.date) { update.push('date=?'); values.push(date(data.date)) }
    if (typeof data.notes === 'string' && data.notes) { update.push('notes=?'); values.push(required(data.notes,'Notes',4096)) }
    if (typeof data.category_id === 'string' && data.category_id) {
      if (!await first(db,'SELECT id FROM categories WHERE id=?',data.category_id)) throw new InputError('Category not found.')
      update.push('category_id=?','category_locked=1'); values.push(data.category_id)
    }
    if (typeof data.merchant_id === 'string' && data.merchant_id) {
      if (!await first(db,'SELECT id FROM merchants WHERE id=?',data.merchant_id)) throw new InputError('Merchant not found.')
      update.push('merchant_id=?','merchant_locked=1'); values.push(data.merchant_id)
    }
    const tags = data.tag_ids === undefined ? undefined : identifiers(data.tag_ids)
    const mutations = update.length ? [sql(db, `UPDATE entries SET ${update.join(',')},updated_at=?
      WHERE kind='transaction' AND id IN (SELECT value FROM json_each(?))`, ...values, new Date().toISOString(), list)] : []
    if (tags) mutations.push(
      sql(db,"DELETE FROM entry_tags WHERE entry_id IN (SELECT id FROM entries WHERE kind='transaction' AND id IN (SELECT value FROM json_each(?)))",list),
      sql(db,"INSERT OR IGNORE INTO entry_tags(entry_id,tag_id) SELECT e.id,t.value FROM entries e CROSS JOIN json_each(?) t WHERE e.kind='transaction' AND e.id IN (SELECT value FROM json_each(?))",JSON.stringify(tags),list),
      sql(db,"UPDATE entries SET tag_locked=1 WHERE kind='transaction' AND id IN (SELECT value FROM json_each(?))",list),
    )
    if (mutations.length) await db.batch([...mutations,touchLedger(db)])
  }
}

export async function saveLabel(db: D1Database, table: 'categories' | 'tags' | 'merchants', input: Input, id?: string) {
  const namespace = table === 'categories' ? 'category' : table === 'tags' ? 'tag' : 'family_merchant'
  const attribute = (key: string) => input[`${namespace}[${key}]`] ?? input[key] ??
    (table === 'merchants' ? input[`merchant[${key}]`] : undefined)
  const name = required(attribute('name'), 'Name')
  const defaultColor = table === 'categories' ? '#6172f3' : table === 'tags' ? '#e99537' : '#6471eb'
  const rawColor = attribute('color')
  const color = typeof rawColor === 'string' && /^#[0-9a-f]{6}$/i.test(rawColor) ? rawColor : defaultColor
  const key = id ?? crypto.randomUUID()
  const existing = await first(db, 'SELECT id FROM ' + table + ' WHERE id = ?', key)
  if (id && !existing) throw new InputError('Item not found.', 404)
  const classification = attribute('classification') === 'income' ? 'income' : 'expense'
  const parent = optional(attribute('parent_id'), 'Parent category', 64)
  if (table === 'categories' && parent) {
    const label = await first<Category>(db, 'SELECT * FROM categories WHERE id = ?', parent)
    if (!label || parent === key || label.parent_id || label.classification !== classification)
      throw new InputError('Choose a root category with the same classification.')
    if (await first(db, 'SELECT id FROM categories WHERE parent_id = ? LIMIT 1', key))
      throw new InputError('This category has child categories.')
  }
  if (table === 'categories') {
    await sql(db, `INSERT INTO categories(id,name,classification,color,parent_id) VALUES (?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,classification=excluded.classification,color=excluded.color,parent_id=excluded.parent_id`,
    key, name, classification, color, parent).run()
  } else if (table === 'tags') {
    await sql(db, `INSERT INTO tags(id,name,color) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,color=excluded.color`,
    key, name, color).run()
  } else {
    await sql(db, `INSERT INTO merchants(id,name,color) VALUES (?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,color=excluded.color`, key, name, color).run()
  }
  return key
}

export async function deleteLabel(db: D1Database, table: 'categories' | 'tags' | 'merchants', id: string) {
  await db.batch([sql(db, 'DELETE FROM ' + table + ' WHERE id = ?', id), touchLedger(db)])
}

export function monthValue(value: unknown) {
  return date(required(value, 'Month', 7) + '-01').slice(0, 7)
}

export async function saveBudget(db: D1Database, data: Input) {
  const month = monthValue(data.month)
  const expected = decimal(data.expected_income ?? '0').abs().toFixed()
  const spending = decimal(data.budgeted_spending ?? '0').abs().toFixed()
  await sql(db, `INSERT INTO budgets(month,expected_income,budgeted_spending,initialized) VALUES (?,?,?,1)
    ON CONFLICT(month) DO UPDATE SET expected_income=excluded.expected_income,budgeted_spending=excluded.budgeted_spending,initialized=1`,
  month, expected, spending).run()
  return month
}

export async function saveBudgetCategory(db: D1Database, data: Input) {
  const month = monthValue(data.month)
  const id = required(data.category_id, 'Category', 64)
  const amount = decimal(data.amount).abs().toFixed()
  const category = await first(db, "SELECT id FROM categories WHERE id = ? AND classification = 'expense'", id)
  if (!category) throw new InputError('Select an expense category.')
  await db.batch([
    sql(db, 'INSERT INTO budgets(month) VALUES (?) ON CONFLICT(month) DO NOTHING', month),
    sql(db, `INSERT INTO budget_categories(month,category_id,amount) VALUES (?,?,?)
      ON CONFLICT(month,category_id) DO UPDATE SET amount=excluded.amount`, month, id, amount),
  ])
}

export type Security = { id: string; ticker: string; exchange: string; name: string; currency: string }
export async function saveSecurity(db: D1Database, data: Input, id?: string) {
  const name = required(data.name, 'Security name')
  const ticker = required(data.ticker, 'Ticker', 36).toUpperCase()
  const exchange = optional(data.exchange, 'Exchange', 40)?.toUpperCase() ?? ''
  const code = currency(data.currency)
  if (id) {
    const existing = await first<Security>(db, 'SELECT * FROM securities WHERE id = ?', id)
    if (!existing) throw new InputError('Security not found.', 404)
    if (existing.currency !== code && await first(db, 'SELECT id FROM entries WHERE security_id = ? LIMIT 1', id))
      throw new InputError('The currency cannot be changed after this security has trades.')
  }
  await db.batch([
    sql(db, `INSERT INTO securities(id,ticker,exchange,name,currency) VALUES (?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET ticker=excluded.ticker,exchange=excluded.exchange,name=excluded.name,currency=excluded.currency`,
    id ?? crypto.randomUUID(), ticker, exchange, name, code),
    touchLedger(db),
  ])
}

export async function getSecurity(db: D1Database, id: unknown) {
  const security = await first<Security>(db, 'SELECT * FROM securities WHERE id = ?', required(id, 'Security', 64))
  if (!security) throw new InputError('Security not found.', 404)
  return security
}

export function priceStatement(db: D1Database, security: string, data: Input) {
  const price = decimal(data.price, 'Price')
  if (!price.gt(0)) throw new InputError('Price must be greater than zero.')
  return sql(db, `INSERT INTO security_prices(security_id,date,price) VALUES (?,?,?)
    ON CONFLICT(security_id,date) DO UPDATE SET price=excluded.price`, security, date(data.date), price.toFixed())
}

export function rateStatement(db: D1Database, data: Input) {
  const from = currency(data.from_currency)
  const to = currency(data.to_currency)
  const rate = decimal(data.rate, 'Exchange rate', 16)
  if (from === to || !rate.gt(0)) throw new InputError('Choose two different currencies and an exchange rate greater than zero.')
  return sql(db, `INSERT INTO exchange_rates(from_currency,to_currency,date,rate) VALUES (?,?,?,?)
    ON CONFLICT(from_currency,to_currency,date) DO UPDATE SET rate=excluded.rate`, from, to, date(data.date), rate.toFixed())
}

export async function tradeInput(db: D1Database, data: Input) {
  const [account, security] = await Promise.all([getAccount(db, data.account_id), getSecurity(db, data.security_id)])
  if (!['investment', 'crypto'].includes(account.type))
    throw new InputError('Select an investment or crypto account.')
  const quantity = decimal(data.quantity, 'Quantity')
  const price = decimal(data.price, 'Trade price')
  if (!quantity.gt(0) || !price.gt(0)) throw new InputError('Quantity and price must be greater than zero.')
  const sale = data.side === 'sell'
  const amount = decimal(quantity.times(price).toFixed()).times(sale ? -1 : 1).toFixed()
  return { accountId: account.id, security: security.id, date: date(data.date), name: optional(data.name, 'Name') ?? security.ticker,
    amount, currency: security.currency, quantity: quantity.times(sale ? -1 : 1).toFixed(), price: price.toFixed(), kind: 'trade' as const }
}

export async function saveTrade(db: D1Database, data: Input, id?: string) {
  const trade = await tradeInput(db, data)
  if (id) {
    const existing = await getEntry(db, id)
    if (existing.kind !== 'trade') throw new InputError('Trade not found.', 404)
  }
  await db.batch([
    ...(id ? [sql(db, 'DELETE FROM entries WHERE id = ?', id)] : []),
    insertEntry(db, id ?? crypto.randomUUID(), trade),
    touchLedger(db),
  ])
}

export async function saveValuation(db: D1Database, data: Input, id?: string) {
  const account = await getAccount(db, data.account_id)
  const day = date(data.date)
  if(day>today()) throw new InputError('Valuation date cannot be in the future.')
  const amount = decimal(data.amount).toFixed()
  const existing = id ? await getEntry(db, id) : await first<Entry>(db, "SELECT * FROM ledger WHERE kind = 'valuation' AND account_id = ? AND date = ?", account.id, day)
  if (existing && existing.kind !== 'valuation') throw new InputError('Valuation not found.', 404)
  const notes = data.notes===undefined ? existing?.notes ?? null : optional(data.notes,'Notes',4096)
  const locked = await first(db, "SELECT id FROM ledger WHERE kind = 'valuation' AND account_id = ? AND date = ? AND id != ?", account.id, day, existing?.id ?? '')
  if (locked) throw new InputError('This account already has a valuation for this date.', 409)
  if(existing?.valuation_type==='opening_anchor') {
    const name=optional(data.name ?? existing.name,'Name') ?? openingAnchorName(account.type)
    await db.batch([
      sql(db,'UPDATE accounts SET opening_balance=?,opening_date=? WHERE id=?',amount,day,account.id),
      sql(db,'UPDATE entries SET date=?,name=?,amount=?,amount_key=?,currency=?,notes=?,updated_at=? WHERE id=?',
        day,name,amount,amountKey(amount),account.currency,notes,new Date().toISOString(),existing.id),
      touchLedger(db),
    ])
    return
  }
  const valuationName=account.type==='loan'?'Manual principal update':
    ['property','investment','vehicle','crypto','other_asset'].includes(account.type)?'Manual value update':'Manual balance update'
  await db.batch([
    ...(existing ? [sql(db, 'DELETE FROM entries WHERE id = ?', existing.id)] : []),
    insertEntry(db, existing?.id ?? crypto.randomUUID(), { accountId: account.id, date: day,
      name: optional(data.name ?? existing?.name, 'Name') ?? valuationName, amount, currency: account.currency, notes,
      kind: 'valuation',valuationType:'reconciliation' }),
    touchLedger(db),
  ])
}

export async function updateCurrentBalance(db:D1Database, accountId:string, currentBalance:string, targetBalance:unknown) {
  const account=await getAccount(db,accountId)
  const target=decimal(targetBalance).toFixed()
  const hasReconciliation=await first(db,"SELECT id FROM ledger WHERE account_id=? AND kind='valuation' AND valuation_type='reconciliation' LIMIT 1",account.id)
  if(['depository','credit_card'].includes(account.type) && !hasReconciliation) {
    const openingBalance=new Money(account.opening_balance).plus(new Money(target).minus(currentBalance)).toFixed()
    await saveAccount(db,{opening_balance:openingBalance},account.id)
    return
  }
  await saveValuation(db,{account_id:account.id,date:today(),amount:target})
}
