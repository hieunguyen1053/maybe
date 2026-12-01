import { InputError, first, rows, sql, touchLedger } from '../application_record'
import { getEntry, type Entry } from '../ledger'
import { Money } from '../../../lib/money'
import { shiftDate } from '../period'

export async function transferCandidates(db: D1Database, entry: Entry) {
  if (entry.kind !== 'transaction' || new Money(entry.amount).isZero()) return []
  const signFilter = entry.amount.startsWith('-')
    ? "e.amount_key>'10000000000000000000'"
    : "e.amount_key<'10000000000000000000'"
  const candidates = await rows<Entry & { account_name: string }>(db, `SELECT e.*,a.name AS account_name
    FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
    WHERE e.id!=? AND e.account_id!=? AND e.kind='transaction' AND e.transfer_id IS NULL
      AND e.date BETWEEN ? AND ? AND ${signFilter}
      AND NOT EXISTS (SELECT 1 FROM rejected_transfers r WHERE (r.inflow_entry_id=e.id AND r.outflow_entry_id=?)
        OR (r.outflow_entry_id=e.id AND r.inflow_entry_id=?))
    ORDER BY ABS(julianday(e.date)-julianday(?)),e.date,e.id LIMIT 20`,
    entry.id, entry.account_id, shiftDate(entry.date,-4), shiftDate(entry.date,4),
    entry.id, entry.id, entry.date)
  const inflow = entry.amount.startsWith('-') ? entry : undefined
  const outflow = inflow ? undefined : entry
  const matched = []
  for (const candidate of candidates) {
    const candidateInflow = candidate.amount.startsWith('-') ? candidate : undefined
    const candidateOutflow = candidateInflow ? undefined : candidate
    if ((inflow && !candidateOutflow) || (outflow && !candidateInflow)) continue
    const source = outflow ?? candidateOutflow!
    const destination = inflow ?? candidateInflow!
    if (source.currency === destination.currency) {
      if (new Money(source.amount).abs().eq(new Money(destination.amount).abs())) matched.push(candidate)
      continue
    }
    const rate = await first<{rate:string}>(db,
      'SELECT rate FROM market_rates WHERE from_currency=? AND to_currency=? AND date=?',
      source.currency,destination.currency,source.date)
    if (!rate) continue
    const converted = new Money(source.amount).abs().times(rate.rate)
    const destinationAmount = new Money(destination.amount).abs()
    const difference = destinationAmount.minus(converted).abs()
    if (difference.div(converted).lte('0.05')) matched.push(candidate)
  }
  return matched
}

export async function autoMatchTransfer(db: D1Database, entryId: string) {
  const entry = await getEntry(db,entryId)
  const candidate = (await transferCandidates(db,entry))[0]
  if (candidate) return matchTransfer(db,entry.id,candidate.id)
}

export async function autoMatchImportedTransfers(db: D1Database, importId: string) {
  const pairs = await rows<{
    inflow_id:string; outflow_id:string; inflow_date:string; outflow_date:string
    inflow_name:string; outflow_name:string; from_name:string; to_name:string; to_type:string; to_classification:string
  }>(db, `SELECT i.id AS inflow_id,o.id AS outflow_id,i.date AS inflow_date,o.date AS outflow_date,
      i.name AS inflow_name,o.name AS outflow_name,oa.name AS from_name,ia.name AS to_name,ia.type AS to_type,ia.classification AS to_classification
    FROM entries i JOIN accounts ia ON ia.id=i.account_id
    JOIN entries o ON o.kind='transaction' AND o.transfer_id IS NULL AND o.account_id!=i.account_id
      AND o.amount_key>'10000000000000000000' AND o.date BETWEEN date(i.date,'-4 day') AND date(i.date,'+4 day')
    JOIN accounts oa ON oa.id=o.account_id
    WHERE i.kind='transaction' AND i.transfer_id IS NULL AND i.amount_key<'10000000000000000000'
      AND ia.active=1 AND oa.active=1 AND (i.import_id=? OR o.import_id=?)
      AND (i.import_id IS NULL OR i.import_id=? OR EXISTS(SELECT 1 FROM imports x WHERE x.id=i.import_id AND x.status='complete'))
      AND (o.import_id IS NULL OR o.import_id=? OR EXISTS(SELECT 1 FROM imports x WHERE x.id=o.import_id AND x.status='complete'))
      AND (
        (i.currency=o.currency AND CAST(i.amount AS REAL)=-CAST(o.amount AS REAL)) OR
        (i.currency!=o.currency AND EXISTS(SELECT 1 FROM market_rates r WHERE r.date=o.date AND r.from_currency=o.currency
          AND r.to_currency=i.currency AND ABS(CAST(i.amount AS REAL)/NULLIF(CAST(o.amount AS REAL)*CAST(r.rate AS REAL),0)) BETWEEN 0.95 AND 1.05))
      )
      AND NOT EXISTS(SELECT 1 FROM transfers t WHERE t.id=i.transfer_id OR t.id=o.transfer_id)
      AND NOT EXISTS(SELECT 1 FROM rejected_transfers r WHERE r.inflow_entry_id=i.id AND r.outflow_entry_id=o.id)
    ORDER BY ABS(julianday(i.date)-julianday(o.date)),i.date,o.date,i.id,o.id`, importId,importId,importId,importId)
  const used = new Set<string>()
  let pending: D1PreparedStatement[] = []
  for (const pair of pairs) {
    if (used.has(pair.inflow_id) || used.has(pair.outflow_id)) continue
    used.add(pair.inflow_id); used.add(pair.outflow_id)
    const id=crypto.randomUUID()
    const prefix=pair.to_classification==='liability'?'Payment':'Transfer'
    const paymentType=pair.to_type==='loan'?'loan_payment':pair.to_classification==='liability'?'cc_payment':'funds_movement'
    pending.push(
      sql(db,"INSERT INTO transfers(id,name,date,status,source,payment_type) VALUES (?,?,?,'confirmed','match',?)",id,prefix+' to '+pair.to_name,pair.inflow_date,paymentType),
      sql(db,"UPDATE entries SET kind='transfer',transfer_id=? WHERE id IN (?,?) AND kind='transaction' AND transfer_id IS NULL",id,pair.inflow_id,pair.outflow_id),
      sql(db,'UPDATE entries SET name=? WHERE id=?',prefix+' from '+pair.from_name,pair.inflow_id),
      sql(db,'UPDATE entries SET name=? WHERE id=?',prefix+' to '+pair.to_name,pair.outflow_id),
    )
    if(pending.length>=60) { await db.batch([...pending,touchLedger(db)]); pending=[] }
  }
  if(pending.length) await db.batch([...pending,touchLedger(db)])
}

export async function matchTransfer(db: D1Database, source: string, target: string) {
  const entry = await getEntry(db, source)
  const match = (await transferCandidates(db, entry)).find((candidate) => candidate.id === target)
  if (!match) throw new InputError('The transactions are no longer eligible to be matched.', 422)
  const id = crypto.randomUUID()
  const inflow = entry.amount.startsWith('-') ? entry : match
  const outflow = inflow.id === entry.id ? match : entry
  const [sourceAccount,destinationAccount] = await Promise.all([
    first<{id:string;name:string}>(db,'SELECT id,name FROM accounts WHERE id=?',outflow.account_id),
    first<{id:string;name:string;type:string;classification:string}>(db,'SELECT id,name,type,classification FROM accounts WHERE id=?',inflow.account_id),
  ])
  if(!sourceAccount || !destinationAccount) throw new InputError('The transfer account no longer exists.',409)
  const paymentType=destinationAccount.type==='loan'?'loan_payment':destinationAccount.classification==='liability'?'cc_payment':'funds_movement'
  const prefix=destinationAccount.classification==='liability'?'Payment':'Transfer'
  const result = await db.batch([
    sql(db, "INSERT INTO transfers(id,name,date,status,source,payment_type) SELECT ?,?,?, 'confirmed','match',? WHERE (SELECT COUNT(*) FROM entries WHERE id IN (?,?) AND kind='transaction' AND transfer_id IS NULL)=2",
      id,prefix+' to '+destinationAccount.name,inflow.date,paymentType,inflow.id,outflow.id),
    sql(db, `UPDATE entries SET kind='transfer',transfer_id=? WHERE id IN (?,?)
      AND EXISTS(SELECT id FROM transfers WHERE id=?)`, id, inflow.id, outflow.id, id),
    sql(db,'UPDATE entries SET name=? WHERE id=?',prefix+' to '+destinationAccount.name,outflow.id),
    sql(db,'UPDATE entries SET name=? WHERE id=?',prefix+' from '+sourceAccount.name,inflow.id),
    touchLedger(db),
  ])
  if (result[0].meta.changes !== 1) throw new InputError('The transactions are no longer eligible to be matched.', 409)
  return id
}

export async function unmatchTransfer(db: D1Database, id: string) {
  const transfer = await first<{ source: string }>(db, 'SELECT source FROM transfers WHERE id=?', id)
  if (!transfer) throw new InputError('Transfer not found', 404)
  const statements: D1PreparedStatement[] = []
  if (transfer.source === 'match') {
    statements.push(sql(db, `INSERT OR IGNORE INTO rejected_transfers(inflow_entry_id,outflow_entry_id)
      SELECT a.id,b.id FROM entries a JOIN entries b ON a.transfer_id=b.transfer_id
      WHERE a.transfer_id=? AND a.amount_key<'10000000000000000000' AND b.amount_key>'10000000000000000000'`, id))
    statements.push(sql(db, "UPDATE entries SET kind='transaction',transfer_id=NULL WHERE transfer_id=?", id))
  } else {
    statements.push(sql(db, "UPDATE entries SET kind='transaction',transfer_id=NULL WHERE transfer_id=?", id))
  }
  await db.batch([...statements, sql(db, 'DELETE FROM transfers WHERE id=?', id), touchLedger(db)])
}
