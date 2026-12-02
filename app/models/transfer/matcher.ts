import { InputError, first, required, rows, sql, touchLedger } from '../application_record'
import { getEntry, type Account, type Entry } from '../ledger'
import { amountKey, Money } from '../../../lib/money'
import { shiftDate } from '../period'

const currentFamily = '(SELECT family_id FROM family_preferences WHERE id=1)'
type MatchAccount = Pick<Account, 'id' | 'name' | 'type' | 'classification'>
export type TransferMatchEntry = Entry & { account_name: string; account_type: Account['type']; account_classification: Account['classification'] }

export async function transferMatchEntry(db: D1Database, id: string) {
  const entry = await first<TransferMatchEntry>(db, `SELECT e.*,a.name AS account_name,a.type AS account_type,a.classification AS account_classification
    FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
    WHERE e.id=? AND a.family_id=${currentFamily} AND e.kind IN ('transaction','transfer')`, id)
  if (!entry) throw new InputError('Transaction not found.', 404)
  return entry
}

export function transferMatchAccounts(db: D1Database, entry: Entry) {
  return rows<MatchAccount>(db, `SELECT id,name,type,classification FROM visible_accounts WHERE family_id=${currentFamily}
    AND id<>? AND status IN ('active','draft') ORDER BY name COLLATE NOCASE`, entry.account_id)
}

function paymentKind(type: string, classification: string) {
  return type === 'loan' ? 'loan_payment' : classification === 'liability' ? 'cc_payment' : 'funds_movement'
}

export async function transferCandidates(db: D1Database, entry: Entry) {
  if (entry.kind !== 'transaction' || new Money(entry.amount).isZero()) return []
  const sourceAccount = await first<{ status: string }>(db, `SELECT status FROM visible_accounts WHERE id=? AND family_id=${currentFamily}`, entry.account_id)
  if(!sourceAccount||!['active','draft'].includes(sourceAccount.status)) return []
  const currentInflow=entry.amount.startsWith('-')
  const signFilter = entry.amount.startsWith('-')
    ? "e.amount_key>'10000000000000000000'"
    : "e.amount_key<'10000000000000000000'"
  const rateJoin=currentInflow
    ? 'LEFT JOIN market_rates r ON r.date=e.date AND r.from_currency=e.currency AND r.to_currency=?'
    : 'LEFT JOIN market_rates r ON r.date=? AND r.from_currency=? AND r.to_currency=e.currency'
  const convertedRatio=currentInflow
    ? 'ABS(CAST(? AS REAL)/NULLIF(CAST(e.amount AS REAL)*CAST(r.rate AS REAL),0))'
    : 'ABS(CAST(e.amount AS REAL)/NULLIF(CAST(? AS REAL)*CAST(r.rate AS REAL),0))'
  const rateArgs=currentInflow?[entry.currency]:[entry.date,entry.currency]
  const candidates = await rows<Entry & { account_name: string; rate: string | null }>(db, `SELECT e.*,a.name AS account_name,r.rate
    FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
    ${rateJoin}
    WHERE e.id!=? AND e.account_id!=? AND a.family_id=${currentFamily} AND a.status IN ('active','draft') AND e.kind='transaction' AND e.transfer_id IS NULL
      AND e.date BETWEEN ? AND ? AND ${signFilter}
      AND ((e.currency=? AND e.amount_key=?) OR (e.currency!=? AND r.rate IS NOT NULL
        AND ${convertedRatio} BETWEEN 0.949 AND 1.051))
    ORDER BY ABS(julianday(e.date)-julianday(?)),e.date,e.id`,
    ...rateArgs,entry.id,entry.account_id,shiftDate(entry.date,-4),shiftDate(entry.date,4),
    entry.currency,amountKey(new Money(entry.amount).negated().toFixed()),entry.currency,entry.amount,entry.date)
  return candidates.filter((candidate) => {
    if (entry.currency === candidate.currency) return true
    if (!candidate.rate) return false
    const [outflow, inflow] = currentInflow ? [candidate, entry] : [entry, candidate]
    const converted = new Money(outflow.amount).times(candidate.rate)
    return !converted.isZero() && new Money(inflow.amount).abs().minus(converted).abs().lte(converted.times('0.05'))
  })
}

export async function autoMatchTransfer(db: D1Database, entryId: string) {
  const entry = await getEntry(db,entryId)
  if(entry.kind==='transaction') await autoMatchPairs(db)
}

async function autoMatchPairs(db:D1Database,importId?:string) {
  const published = "(x.status='complete' OR (x.status='failed' AND x.failure_kind='revert'))"
  const importVisibilityFilter=importId
    ? `AND (i.import_id IS NULL OR i.import_id=? OR EXISTS(SELECT 1 FROM imports x WHERE x.id=i.import_id AND ${published}))
      AND (o.import_id IS NULL OR o.import_id=? OR EXISTS(SELECT 1 FROM imports x WHERE x.id=o.import_id AND ${published}))`
    : `AND (i.import_id IS NULL OR EXISTS(SELECT 1 FROM imports x WHERE x.id=i.import_id AND ${published}))
      AND (o.import_id IS NULL OR EXISTS(SELECT 1 FROM imports x WHERE x.id=o.import_id AND ${published}))`
  const importArgs=importId?[importId,importId]:[]
  const pairs = await rows<{
    inflow_id:string; outflow_id:string; inflow_date:string; outflow_date:string
    inflow_account_id:string; outflow_account_id:string
    inflow_name:string; outflow_name:string; inflow_amount:string; outflow_amount:string; inflow_currency:string; outflow_currency:string
    rate:string|null;to_name:string; to_classification:string; from_type:string; from_classification:string
  }>(db, `SELECT i.id AS inflow_id,o.id AS outflow_id,i.date AS inflow_date,o.date AS outflow_date,
      i.account_id AS inflow_account_id,o.account_id AS outflow_account_id,
      i.name AS inflow_name,o.name AS outflow_name,i.amount AS inflow_amount,o.amount AS outflow_amount,
      i.currency AS inflow_currency,o.currency AS outflow_currency,r.rate,ia.name AS to_name,ia.classification AS to_classification,
      oa.type AS from_type,oa.classification AS from_classification
    FROM entries i JOIN accounts ia ON ia.id=i.account_id
    JOIN entries o ON o.kind='transaction' AND o.transfer_id IS NULL AND o.account_id!=i.account_id
      AND o.amount_key>'10000000000000000000' AND o.date BETWEEN date(i.date,'-4 day') AND date(i.date,'+4 day')
    JOIN accounts oa ON oa.id=o.account_id
    LEFT JOIN market_rates r ON r.date=o.date AND r.from_currency=o.currency AND r.to_currency=i.currency
    WHERE i.kind='transaction' AND i.transfer_id IS NULL AND i.amount_key<'10000000000000000000'
      AND ia.status IN ('active','draft') AND oa.status IN ('active','draft')
      AND ia.family_id=${currentFamily} AND oa.family_id=ia.family_id
      ${importVisibilityFilter}
      AND (
        (i.currency=o.currency AND CAST(i.amount AS REAL)=-CAST(o.amount AS REAL)) OR
        (i.currency!=o.currency AND r.rate IS NOT NULL
          AND ABS(CAST(i.amount AS REAL)/NULLIF(CAST(o.amount AS REAL)*CAST(r.rate AS REAL),0)) BETWEEN 0.949 AND 1.051)
      )
      AND NOT EXISTS(SELECT 1 FROM transfers t WHERE t.id=i.transfer_id OR t.id=o.transfer_id)
      AND NOT EXISTS(SELECT 1 FROM rejected_transfers r WHERE r.inflow_entry_id=i.id AND r.outflow_entry_id=o.id)
    ORDER BY ABS(julianday(i.date)-julianday(o.date)),i.date,o.date,i.id,o.id`, ...importArgs)
  const used = new Set<string>()
  let pending: D1PreparedStatement[] = []
  for (const pair of pairs) {
    if(pair.inflow_currency===pair.outflow_currency) {
      if(!new Money(pair.inflow_amount).abs().eq(new Money(pair.outflow_amount).abs())) continue
    } else {
      if(!pair.rate) continue
      const converted=new Money(pair.outflow_amount).abs().times(pair.rate)
      if(converted.isZero()||new Money(pair.inflow_amount).abs().minus(converted).abs().div(converted).gt('0.05')) continue
    }
    if (used.has(pair.inflow_id) || used.has(pair.outflow_id)) continue
    used.add(pair.inflow_id); used.add(pair.outflow_id)
    const id=crypto.randomUUID()
    const prefix=pair.to_classification==='liability'?'Payment':'Transfer'
    const paymentType=paymentKind(pair.from_type,pair.from_classification)
    pending.push(
      sql(db, `INSERT INTO transfers(id,name,date,status,source,payment_type,inflow_entry_id,outflow_entry_id)
        SELECT ?,?,?,'pending','match',?,?,? WHERE (
          SELECT COUNT(*) FROM entries WHERE kind='transaction' AND transfer_id IS NULL
            AND ((id=? AND account_id=?) OR (id=? AND account_id=?))
        )=2`, id, prefix+' to '+pair.to_name, pair.inflow_date, paymentType, pair.inflow_id, pair.outflow_id,
      pair.inflow_id, pair.inflow_account_id, pair.outflow_id, pair.outflow_account_id),
      sql(db, `UPDATE entries SET kind='transfer',transfer_id=?,transaction_kind=CASE WHEN id=? THEN ? ELSE 'funds_movement' END
        WHERE id IN (?,?) AND EXISTS(SELECT 1 FROM transfers WHERE id=?)`, id, pair.outflow_id, paymentType, pair.inflow_id, pair.outflow_id, id),
    )
    if(pending.length>=60) { await db.batch([...pending,touchLedger(db)]); pending=[] }
  }
  if(pending.length) await db.batch([...pending,touchLedger(db)])
}

export async function autoMatchImportedTransfers(db:D1Database,importId:string) {
  await autoMatchPairs(db,importId)
}

const unchangedTransaction = `EXISTS (SELECT 1 FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
  WHERE e.id=? AND e.account_id=? AND e.date=? AND e.amount_key=? AND e.currency=?
    AND a.family_id=${currentFamily} AND e.kind='transaction' AND e.transfer_id IS NULL)`

function matchSnapshot(entry: Entry) {
  return [entry.id, entry.account_id, entry.date, amountKey(entry.amount), entry.currency]
}

function matchConflict() {
  return new InputError('The transactions are no longer eligible to be matched.', 409)
}

export async function matchTransfer(db: D1Database, source: TransferMatchEntry, targetId: unknown) {
  const target = await transferMatchEntry(db, required(targetId, 'Matching transaction', 64))
  if (source.account_id === target.account_id) throw new InputError('Select a different account.')
  if (source.transfer_id && source.transfer_id === target.transfer_id) {
    const id = source.transfer_id
    const [confirmed] = await db.batch([
      sql(db, `UPDATE transfers SET status='confirmed' WHERE id=? AND
        (SELECT COUNT(*) FROM entries WHERE id IN (?,?) AND transfer_id=?)=2`, id, source.id, target.id, id),
      touchLedger(db),
    ])
    if (confirmed.meta.changes !== 1) throw matchConflict()
    return id
  }
  if (source.transfer_id || target.transfer_id) throw matchConflict()
  const [inflow, outflow] = new Money(source.amount).lt(0) ? [source, target] : [target, source]
  const incoming = new Money(inflow.amount)
  const outgoing = new Money(outflow.amount)
  const opposite = inflow.currency === outflow.currency ? incoming.plus(outgoing).isZero() : incoming.lt(0) && outgoing.gt(0)
  if (!opposite) throw new InputError('Must have opposite amounts.')
  if (inflow.date < shiftDate(outflow.date, -4) || inflow.date > shiftDate(outflow.date, 4))
    throw new InputError('Must be within 4 days.')
  const id = crypto.randomUUID()
  const paymentType = paymentKind(outflow.account_type, outflow.account_classification)
  const prefix = inflow.account_classification === 'liability' ? 'Payment' : 'Transfer'
  const [matched] = await db.batch([
    sql(db, `INSERT INTO transfers(id,name,date,status,source,payment_type,inflow_entry_id,outflow_entry_id)
      SELECT ?,?,?,'confirmed','match',?,?,? WHERE ${unchangedTransaction} AND ${unchangedTransaction}`,
      id, `${prefix} to ${inflow.account_name}`, inflow.date, paymentType, inflow.id, outflow.id, ...matchSnapshot(inflow), ...matchSnapshot(outflow)),
    sql(db, `UPDATE entries SET kind='transfer',transfer_id=?,transaction_kind=CASE WHEN id=? THEN ? ELSE 'funds_movement' END
      WHERE id IN (?,?) AND EXISTS(SELECT 1 FROM transfers WHERE id=?)`, id, outflow.id, paymentType, inflow.id, outflow.id, id),
    touchLedger(db),
  ])
  if (matched.meta.changes !== 1) throw matchConflict()
  return id
}

export async function createTransferMatch(db: D1Database, source: TransferMatchEntry, targetId: unknown) {
  if (source.transfer_id) throw matchConflict()
  const target = await first<MatchAccount>(db, `SELECT id,name,type,classification FROM visible_accounts WHERE id=? AND family_id=${currentFamily}`,
    required(targetId, 'Target account', 64))
  if (!target) throw new InputError('Account not found.', 404)
  if (target.id === source.account_id) throw new InputError('Select a different account.')

  const id = crypto.randomUUID()
  const counterpart = crypto.randomUUID()
  const outgoing = new Money(source.amount).gt(0)
  const from = outgoing ? { type:source.account_type, classification:source.account_classification } : target
  const to = outgoing ? target : { name:source.account_name, classification:source.account_classification }
  const paymentType = paymentKind(from.type, from.classification)
  const prefix = to.classification === 'liability' ? 'Payment' : 'Transfer'
  const amount = new Money(source.amount).negated().toFixed()
  const [matched] = await db.batch([
    sql(db, `INSERT INTO transfers(id,name,date,status,source,payment_type,inflow_entry_id,outflow_entry_id)
      SELECT ?,?,?,'confirmed','match',?,?,? WHERE ${unchangedTransaction}
      AND EXISTS(SELECT 1 FROM visible_accounts WHERE id=? AND family_id=${currentFamily})`,
      id, `${prefix} to ${to.name}`, source.date, paymentType, outgoing ? counterpart : source.id, outgoing ? source.id : counterpart,
      ...matchSnapshot(source), target.id),
    sql(db, `INSERT INTO entries(id,account_id,kind,transaction_kind,date,name,amount,amount_key,currency,transfer_id,transaction_id)
      SELECT ?,?,'transfer',?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM transfers WHERE id=?)`,
      counterpart, target.id, outgoing ? 'funds_movement' : paymentType, source.date, `Transfer to ${to.name}`, amount,
      amountKey(amount), source.currency, id, crypto.randomUUID(), id),
    sql(db, `UPDATE entries SET kind='transfer',transfer_id=?,transaction_kind=? WHERE id=?
      AND EXISTS(SELECT 1 FROM transfers WHERE id=?)`, id, outgoing ? paymentType : 'funds_movement', source.id, id),
    touchLedger(db),
  ])
  if (matched.meta.changes !== 1) throw matchConflict()
  return id
}

export async function unmatchTransfer(db: D1Database, id: string, reject=false) {
  const transfer = await first<{ inflow_entry_id: string | null; outflow_entry_id: string | null }>(db,
    'SELECT inflow_entry_id,outflow_entry_id FROM transfers WHERE id=?', id)
  if (!transfer) throw new InputError('Transfer not found', 404)
  const statements: D1PreparedStatement[] = []
  if (reject) {
    statements.push(sql(db, `INSERT OR IGNORE INTO rejected_transfers(inflow_entry_id,outflow_entry_id)
      SELECT a.id,b.id FROM entries a JOIN entries b ON a.transfer_id=b.transfer_id
      WHERE a.transfer_id=? AND (a.id=? OR (? IS NULL AND a.amount_key<'10000000000000000000'))
        AND (b.id=? OR (? IS NULL AND b.amount_key>'10000000000000000000'))`,
    id,transfer.inflow_entry_id,transfer.inflow_entry_id,transfer.outflow_entry_id,transfer.outflow_entry_id))
    statements.push(sql(db, "UPDATE entries SET kind='transaction',transfer_id=NULL,transaction_kind='standard' WHERE transfer_id=?", id))
  } else {
    statements.push(sql(db, "UPDATE entries SET kind='transaction',transfer_id=NULL,transaction_kind='standard' WHERE transfer_id=?", id))
  }
  await db.batch([...statements, sql(db, 'DELETE FROM transfers WHERE id=?', id), touchLedger(db)])
}
