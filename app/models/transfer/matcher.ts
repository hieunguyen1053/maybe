import { InputError, first, rows, sql, touchLedger } from '../application_record'
import { getEntry, type Entry } from '../ledger'
import { amountKey, Money } from '../../../lib/money'
import { shiftDate } from '../period'

export async function transferCandidates(db: D1Database, entry: Entry, includeRejected=false) {
  if (entry.kind !== 'transaction' || new Money(entry.amount).isZero()) return []
  const sourceAccount=await first<{status:string}>(db,'SELECT status FROM visible_accounts WHERE id=?',entry.account_id)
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
  const candidates = await rows<Entry & { account_name: string }>(db, `SELECT e.*,a.name AS account_name
    FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
    ${rateJoin}
    WHERE e.id!=? AND e.account_id!=? AND a.status IN ('active','draft') AND e.kind='transaction' AND e.transfer_id IS NULL
      AND e.date BETWEEN ? AND ? AND ${signFilter}
      ${includeRejected ? '' : `AND NOT EXISTS (SELECT 1 FROM rejected_transfers r WHERE (r.inflow_entry_id=e.id AND r.outflow_entry_id=?)
        OR (r.outflow_entry_id=e.id AND r.inflow_entry_id=?))`}
      AND ((e.currency=? AND e.amount_key=?) OR (e.currency!=? AND r.rate IS NOT NULL
        AND ${convertedRatio} BETWEEN 0.949 AND 1.051))
    ORDER BY ABS(julianday(e.date)-julianday(?)),e.date,e.id`,
    ...rateArgs,entry.id,entry.account_id,shiftDate(entry.date,-4),shiftDate(entry.date,4),
    ...(includeRejected?[]:[entry.id,entry.id]),entry.currency,amountKey(new Money(entry.amount).negated().toFixed()),entry.currency,entry.amount,entry.date)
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
  if(entry.kind==='transaction') await autoMatchPairs(db)
}

async function autoMatchPairs(db:D1Database,importId?:string) {
  const importVisibilityFilter=importId
    ? `AND (i.import_id IS NULL OR i.import_id=? OR EXISTS(SELECT 1 FROM imports x WHERE x.id=i.import_id AND x.status='complete'))
      AND (o.import_id IS NULL OR o.import_id=? OR EXISTS(SELECT 1 FROM imports x WHERE x.id=o.import_id AND x.status='complete'))`
    : `AND (i.import_id IS NULL OR EXISTS(SELECT 1 FROM imports x WHERE x.id=i.import_id AND x.status='complete'))
      AND (o.import_id IS NULL OR EXISTS(SELECT 1 FROM imports x WHERE x.id=o.import_id AND x.status='complete'))`
  const importArgs=importId?[importId,importId]:[]
  const pairs = await rows<{
    inflow_id:string; outflow_id:string; inflow_date:string; outflow_date:string
    inflow_name:string; outflow_name:string; inflow_amount:string; outflow_amount:string; inflow_currency:string; outflow_currency:string
    rate:string|null;to_name:string; to_classification:string; from_type:string; from_classification:string
  }>(db, `SELECT i.id AS inflow_id,o.id AS outflow_id,i.date AS inflow_date,o.date AS outflow_date,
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
    const paymentType=pair.from_type==='loan'?'loan_payment':pair.from_classification==='liability'?'cc_payment':'funds_movement'
    pending.push(
      sql(db, `INSERT INTO transfers(id,name,date,status,source,payment_type,inflow_entry_id,outflow_entry_id)
        SELECT ?,?,?,'pending','match',?,?,? WHERE (
          SELECT COUNT(*) FROM entries WHERE id IN (?,?) AND kind='transaction' AND transfer_id IS NULL
        )=2`, id, prefix+' to '+pair.to_name, pair.inflow_date, paymentType, pair.inflow_id, pair.outflow_id, pair.inflow_id, pair.outflow_id),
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

export async function matchTransfer(db: D1Database, source: string, target: string, status:'pending'|'confirmed'='pending',includeRejected=true) {
  const entry = await getEntry(db, source)
  const match = (await transferCandidates(db, entry,includeRejected)).find((candidate) => candidate.id === target)
  if (!match) throw new InputError('The transactions are no longer eligible to be matched.', 422)
  const id = crypto.randomUUID()
  const inflow = entry.amount.startsWith('-') ? entry : match
  const outflow = inflow.id === entry.id ? match : entry
  const [sourceAccount,destinationAccount] = await Promise.all([
    first<{id:string;name:string;type:string;classification:string}>(db,'SELECT id,name,type,classification FROM accounts WHERE id=?',outflow.account_id),
    first<{id:string;name:string;type:string;classification:string}>(db,'SELECT id,name,type,classification FROM accounts WHERE id=?',inflow.account_id),
  ])
  if(!sourceAccount || !destinationAccount) throw new InputError('The transfer account no longer exists.',409)
  const paymentType=sourceAccount.type==='loan'?'loan_payment':sourceAccount.classification==='liability'?'cc_payment':'funds_movement'
  const result = await db.batch([
    sql(db, `INSERT INTO transfers(id,name,date,status,source,payment_type,inflow_entry_id,outflow_entry_id)
      SELECT ?,?,?,?,'match',?,?,? WHERE (SELECT COUNT(*) FROM entries WHERE id IN (?,?) AND kind='transaction' AND transfer_id IS NULL)=2`,
      id,(destinationAccount.classification==='liability'?'Payment':'Transfer')+' to '+destinationAccount.name,
      inflow.date,status,paymentType,inflow.id,outflow.id,inflow.id,outflow.id),
    sql(db, `UPDATE entries SET kind='transfer',transfer_id=?,transaction_kind=CASE WHEN id=? THEN ? ELSE 'funds_movement' END WHERE id IN (?,?)
      AND EXISTS(SELECT id FROM transfers WHERE id=?)`, id,outflow.id,paymentType,inflow.id,outflow.id,id),
    touchLedger(db),
  ])
  if (result[0].meta.changes !== 1) throw new InputError('The transactions are no longer eligible to be matched.', 409)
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
