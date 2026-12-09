import { InputError, first, required, rows, sql, touchLedger } from '../application_record'
import { accountIdLength, getAccount, getEntry, type Account, type CreationReceipt, type Entry } from '../ledger'
import { amountKey, Money } from '../../../lib/money'
import { shiftDate } from '../period'
import { commitAccountWrites } from '../sync'
import { transferPaymentKind } from './attributes'
import type { JobQueue } from '../../jobs/dispatch'

const currentFamily = '(SELECT family_id FROM family_preferences WHERE id=1)'
type MatchAccount = Pick<Account, 'id' | 'name' | 'type' | 'classification'>
export type TransferMatchEntry = Entry & { account_name: string; account_type: Account['type']; account_classification: Account['classification'] }

export async function transferMatchEntry(db: D1Database, id: string) {
  const entry=await getEntry(db,id)
  if(entry.kind!=='transaction'&&entry.kind!=='transfer') throw new InputError('Transaction not found.',404)
  const account=await getAccount(db,entry.account_id)
  return {...entry,account_name:account.name,account_type:account.type,account_classification:account.classification}
}

export function transferMatchAccounts(db: D1Database, entry: Entry) {
  return rows<MatchAccount>(db, `SELECT id,name,type,classification FROM visible_accounts WHERE family_id=${currentFamily}
    AND id<>? AND status IN ('active','draft') ORDER BY name COLLATE NOCASE`, entry.account_id)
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
    ORDER BY ABS(julianday(e.date)-julianday(?))`,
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

type SyncMatch = { id:string; familyId:string; lease:number; cursor:string }

async function autoMatchPairs(db:D1Database,sync?:SyncMatch) {
  const family = sync ? '?' : currentFamily
  const leaseGuard = sync ? `AND EXISTS(SELECT 1 FROM jobs WHERE id=? AND state='running' AND lease=? AND cursor=?
    AND sync_family_id=${currentFamily})` : ''
  const guardArgs = sync ? [sync.id,sync.lease,sync.cursor] as const : []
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
    FROM ledger i JOIN visible_accounts ia ON ia.id=i.account_id
    JOIN ledger o ON o.kind='transaction' AND o.transfer_id IS NULL AND o.account_id!=i.account_id
      AND o.amount_key>'10000000000000000000' AND o.date BETWEEN date(i.date,'-4 day') AND date(i.date,'+4 day')
    JOIN visible_accounts oa ON oa.id=o.account_id
    LEFT JOIN market_rates r ON r.date=o.date AND r.from_currency=o.currency AND r.to_currency=i.currency
    WHERE i.kind='transaction' AND i.transfer_id IS NULL AND i.amount_key<'10000000000000000000'
      AND ia.status IN ('active','draft') AND oa.status IN ('active','draft')
      AND ia.family_id=${family} AND oa.family_id=ia.family_id
      AND (
        (i.currency=o.currency AND CAST(i.amount AS REAL)=-CAST(o.amount AS REAL)) OR
        (i.currency!=o.currency AND r.rate IS NOT NULL
          AND ABS(CAST(i.amount AS REAL)/NULLIF(CAST(o.amount AS REAL)*CAST(r.rate AS REAL),0)) BETWEEN 0.949 AND 1.051)
      )
      AND NOT EXISTS(SELECT 1 FROM transfers t WHERE t.id=i.transfer_id OR t.id=o.transfer_id)
      AND NOT EXISTS(SELECT 1 FROM rejected_transfers r WHERE r.inflow_entry_id=i.id AND r.outflow_entry_id=o.id)
    ORDER BY ABS(julianday(i.date)-julianday(o.date))`,...(sync?[sync.familyId]:[]))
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
    const paymentType=transferPaymentKind(pair.from_type,pair.from_classification)
    pending.push(
      sql(db, `INSERT INTO transfers(id,name,date,status,source,payment_type,inflow_entry_id,outflow_entry_id)
        SELECT ?,?,?,'pending','match',?,?,? WHERE (
          SELECT COUNT(*) FROM ledger e JOIN visible_accounts a ON a.id=e.account_id WHERE e.kind='transaction' AND e.transfer_id IS NULL
            AND a.family_id=${currentFamily} AND a.status IN ('active','draft')
            AND ((e.id=? AND e.account_id=? AND e.date=? AND e.amount=? AND e.currency=?)
              OR (e.id=? AND e.account_id=? AND e.date=? AND e.amount=? AND e.currency=?))
        )=2 AND NOT EXISTS(SELECT 1 FROM rejected_transfers WHERE inflow_entry_id=? AND outflow_entry_id=?) ${leaseGuard}`,
      id, prefix+' to '+pair.to_name, pair.inflow_date, paymentType, pair.inflow_id, pair.outflow_id,
      pair.inflow_id,pair.inflow_account_id,pair.inflow_date,pair.inflow_amount,pair.inflow_currency,
      pair.outflow_id,pair.outflow_account_id,pair.outflow_date,pair.outflow_amount,pair.outflow_currency,
      pair.inflow_id,pair.outflow_id,...guardArgs),
      sql(db, `UPDATE entries SET kind='transfer',transfer_id=?,transaction_kind=CASE WHEN id=? THEN ? ELSE 'funds_movement' END
        WHERE id IN (?,?) AND EXISTS(SELECT 1 FROM transfers WHERE id=?)`, id, pair.outflow_id, paymentType, pair.inflow_id, pair.outflow_id, id),
    )
    if(pending.length>=60) { await publishMatches(db,pending,leaseGuard,guardArgs); pending=[] }
  }
  if(pending.length) await publishMatches(db,pending,leaseGuard,guardArgs)
}

function publishMatches(db:D1Database,statements:D1PreparedStatement[],leaseGuard:string,args:readonly (string|number)[]) {
  return db.batch([...statements,leaseGuard
    ? sql(db,'UPDATE ledger_revision SET revision=revision+1 WHERE id=1 '+leaseGuard,...args) : touchLedger(db)])
}

export function autoMatchFamilyTransfers(db:D1Database,sync:SyncMatch) {
  return autoMatchPairs(db,sync)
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

export async function matchTransfer(db: D1Database, source: TransferMatchEntry, targetId: unknown, queue?:JobQueue,receipt?:CreationReceipt) {
  const target = await transferMatchEntry(db, required(targetId, 'Matching transaction', 64))
  if (source.account_id === target.account_id) throw new InputError('Select a different account.')
  if (source.transfer_id && source.transfer_id === target.transfer_id) {
    const id = source.transfer_id
    const [confirmed] = await commitAccountWrites(db,[
      sql(db, `UPDATE transfers SET status='confirmed' WHERE id=? AND
        (SELECT COUNT(*) FROM entries WHERE id IN (?,?) AND transfer_id=?)=2`, id, source.id, target.id, id),
      touchLedger(db),...(receipt?[receipt(id,{query:"SELECT 1 FROM transfers WHERE id=? AND status='confirmed'",values:[id]})]:[]),
    ],[source.account_id,target.account_id],queue,{
      query:"SELECT 1 FROM transfers WHERE id=? AND status='confirmed' AND inflow_entry_id IN (?,?) AND outflow_entry_id IN (?,?)",
      values:[id,source.id,target.id,source.id,target.id],
    })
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
  const paymentType = transferPaymentKind(outflow.account_type, outflow.account_classification)
  const prefix = inflow.account_classification === 'liability' ? 'Payment' : 'Transfer'
  const [matched] = await commitAccountWrites(db,[
    sql(db, `INSERT INTO transfers(id,name,date,status,source,payment_type,inflow_entry_id,outflow_entry_id)
      SELECT ?,?,?,'confirmed','match',?,?,? WHERE ${unchangedTransaction} AND ${unchangedTransaction}`,
      id, `${prefix} to ${inflow.account_name}`, inflow.date, paymentType, inflow.id, outflow.id, ...matchSnapshot(inflow), ...matchSnapshot(outflow)),
    sql(db, `UPDATE entries SET kind='transfer',transfer_id=?,transaction_kind=CASE WHEN id=? THEN ? ELSE 'funds_movement' END
      WHERE id IN (?,?) AND EXISTS(SELECT 1 FROM transfers WHERE id=?)`, id, outflow.id, paymentType, inflow.id, outflow.id, id),
    touchLedger(db),...(receipt?[receipt(id,{query:"SELECT 1 FROM transfers WHERE id=? AND status='confirmed'",values:[id]})]:[]),
  ],[source.account_id,target.account_id],queue,{query:'SELECT 1 FROM transfers WHERE id=?',values:[id]})
  if (matched.meta.changes !== 1) throw matchConflict()
  return id
}

export async function createTransferMatch(db: D1Database, source: TransferMatchEntry, targetId: unknown, queue?:JobQueue,receipt?:CreationReceipt) {
  if (source.transfer_id) throw matchConflict()
  const targetAccount=await getAccount(db,required(targetId,'Target account',accountIdLength))
  const target:MatchAccount=targetAccount
  if (target.id === source.account_id) throw new InputError('Select a different account.')

  const id = crypto.randomUUID()
  const counterpart = crypto.randomUUID()
  const outgoing = new Money(source.amount).gt(0)
  const from = outgoing ? { type:source.account_type, classification:source.account_classification } : target
  const to = outgoing ? target : { name:source.account_name, classification:source.account_classification }
  const paymentType = transferPaymentKind(from.type, from.classification)
  const prefix = to.classification === 'liability' ? 'Payment' : 'Transfer'
  const amount = new Money(source.amount).negated().toFixed()
  const [matched] = await commitAccountWrites(db,[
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
    touchLedger(db),...(receipt?[receipt(id,{query:"SELECT 1 FROM transfers WHERE id=?",values:[id]})]:[]),
  ],[source.account_id,target.id],queue,{query:'SELECT 1 FROM transfers WHERE id=?',values:[id]})
  if (matched.meta.changes !== 1) throw matchConflict()
  return id
}
