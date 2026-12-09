import { commitAccountWrites } from './sync'
import type { JobQueue } from '../jobs/dispatch'
import { first, InputError, optional, required, rows, sql, touchLedger } from './application_record'
import { accountIdLength, labelIdLength, transferEntries, type Account } from './ledger'
import { transferNames, transferPaymentKind } from './transfer/attributes'

type TransferRecord = {id:string; notes:string|null; status:'pending'|'confirmed'; source:'manual'|'match'; inflow_entry_id:string|null; outflow_entry_id:string|null}
export type TransferLeg = Awaited<ReturnType<typeof transferEntries>>[number]
export type Transfer = TransferRecord & {inflow:TransferLeg;outflow:TransferLeg}

export async function findTransfer(db:D1Database,id:string):Promise<Transfer> {
  const [transfer,entries] = await Promise.all([
    first<TransferRecord>(db,'SELECT id,notes,status,source,inflow_entry_id,outflow_entry_id FROM transfers WHERE id=?',id),
    transferEntries(db,id),
  ])
  if (!transfer || entries.length!==2) throw new InputError('Transfer not found.',404)

  const missingRole = !transfer.inflow_entry_id || !transfer.outflow_entry_id
  const legacyInflow = missingRole?entries.find(({id:entryId})=>entryId===id+':in'):undefined
  const legacyOutflow = missingRole?entries.find(({id:entryId})=>entryId===id+':out'):undefined
  // Older zero-value transfers cannot recover a direction from the sign alone.
  if (legacyInflow && legacyOutflow) return {...transfer,inflow:legacyInflow,outflow:legacyOutflow}
  const inflow = entries.find((entry)=>transfer.inflow_entry_id?entry.id===transfer.inflow_entry_id:entry.amount.startsWith('-'))
  const outflow = entries.find((entry)=>transfer.outflow_entry_id?entry.id===transfer.outflow_entry_id:!entry.amount.startsWith('-'))
  if (!inflow || !outflow || inflow.id===outflow.id) throw new InputError('Transfer not found.',404)
  return {...transfer,inflow,outflow}
}

const samePair = 'id=? AND inflow_entry_id IS ? AND outflow_entry_id IS ?'

function pairArgs(transfer:Transfer) {
  return [transfer.id,transfer.inflow_entry_id,transfer.outflow_entry_id] as const
}

const household = '(SELECT family_id FROM family_preferences WHERE id=1)'
const eligibleTransferAccount = `FROM visible_accounts WHERE family_id=${household} AND (id=? OR (status='active' AND currency=?))`
type TransferAccount = Pick<Account, 'id' | 'name' | 'currency' | 'type' | 'classification'>

export function transferAccountChoices(db: D1Database, leg: TransferLeg) {
  return rows<TransferAccount>(db, `SELECT id,name,currency,type,classification ${eligibleTransferAccount} ORDER BY name COLLATE NOCASE,id`,
    leg.account_id,leg.currency)
}

async function transferAccount(db: D1Database, leg: TransferLeg, accountId: string, direction: 'From' | 'To') {
  const account = await first<TransferAccount>(db,`SELECT id,name,currency,type,classification ${eligibleTransferAccount} AND id=?`,
    leg.account_id,leg.currency,accountId)
  if (!account) throw new InputError(`Choose an active ${leg.currency} account for ${direction}.`)
  return account
}

export async function changeTransferAccounts(db: D1Database, transfer: Transfer, input: {
  from: unknown; to: unknown; currentFrom: unknown; currentTo: unknown
},queue?:JobQueue) {
  const { inflow, outflow } = transfer
  const conflict = 'This transfer or one of its accounts changed. Choose the accounts again.'
  if (required(input.currentFrom,'Current From account',accountIdLength) !== outflow.account_id ||
      required(input.currentTo,'Current To account',accountIdLength) !== inflow.account_id) throw new InputError(conflict,409)
  const fromId = required(input.from,'From account',accountIdLength)
  const toId = required(input.to,'To account',accountIdLength)
  if (fromId === toId) throw new InputError('Choose different accounts for From and To.')
  if (fromId === outflow.account_id && toId === inflow.account_id) return false

  const [from,to] = await Promise.all([
    transferAccount(db,outflow,fromId,'From'), transferAccount(db,inflow,toId,'To'),
  ])
  // Manual transfers and matches use different accounts to classify payments.
  const paymentAccount = transfer.source === 'manual' ? to : from
  const paymentKind = transferPaymentKind(paymentAccount.type,paymentAccount.classification)
  const names = transferNames(from.name,to)
  const previousNames = transfer.source === 'manual'
    ? transferNames(outflow.account_name,{name:inflow.account_name,classification:inflow.account_classification}) : undefined
  const currentLeg = `SELECT 1 FROM ledger e JOIN visible_accounts a ON a.id=e.account_id
    WHERE a.family_id=${household} AND e.id=? AND e.account_id=? AND e.currency=? AND e.kind='transfer'
      AND e.transfer_id=transfers.id AND a.name=? AND a.classification=?`
  const currentLegArgs = (leg:TransferLeg) => [leg.id,leg.account_id,leg.currency,leg.account_name,leg.account_classification]
  const chosenAccount = `SELECT 1 ${eligibleTransferAccount} AND id=? AND name=? AND type=? AND classification=?`
  const chosenAccountArgs = (leg:TransferLeg,account:TransferAccount) =>
    [leg.account_id,leg.currency,account.id,account.name,account.type,account.classification]

  // Gate both entry changes on the transfer snapshot checked in the same D1 batch.
  const [updated] = await commitAccountWrites(db,[
    sql(db,`UPDATE transfers SET name=?,payment_type=? WHERE ${samePair} AND source=?
      AND EXISTS(${currentLeg}) AND EXISTS(${currentLeg}) AND EXISTS(${chosenAccount}) AND EXISTS(${chosenAccount})`,
    names.outflow,paymentKind,...pairArgs(transfer),transfer.source,...currentLegArgs(outflow),...currentLegArgs(inflow),
    ...chosenAccountArgs(outflow,from),...chosenAccountArgs(inflow,to)),
    sql(db,`UPDATE entries SET account_id=CASE WHEN id=? THEN ? ELSE ? END,
      transaction_kind=CASE WHEN id=? THEN ? ELSE 'funds_movement' END,
      name=CASE WHEN name_locked=0 AND id=? AND name=? THEN ?
        WHEN name_locked=0 AND id=? AND name=? THEN ? ELSE name END,updated_at=?
      WHERE transfer_id=? AND id IN (?,?) AND changes()=1`,
    outflow.id,fromId,toId,outflow.id,paymentKind,
    outflow.id,previousNames?.outflow??null,names.outflow,inflow.id,previousNames?.inflow??null,names.inflow,
    new Date().toISOString(),transfer.id,outflow.id,inflow.id),
    sql(db,'UPDATE ledger_revision SET revision=revision+1 WHERE id=1 AND changes()=2'),
  ],[fromId,toId,outflow.account_id,inflow.account_id],queue)
  if (updated.meta.changes !== 1) throw new InputError(conflict,409)
  return true
}

export async function updateTransferDetails(db:D1Database,transfer:Transfer,input:{category?:string;notes?:string;status?:string}) {
  const category = optional(input.category,'Category',labelIdLength)
  if (category && !await first(db,`SELECT id FROM categories WHERE id=?
    AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)`,category)) {
    throw new InputError('Category not found.')
  }
  const notes = input.notes??null
  const pair = pairArgs(transfer)
  const [updated] = await db.batch([
    sql(db,`UPDATE transfers SET notes=?,status=CASE WHEN ? THEN 'confirmed' ELSE status END WHERE ${samePair}`,
      notes,Number(input.status==='confirmed'),...pair),
    sql(db,`UPDATE entries SET category_id=? WHERE id=? AND transfer_id=?
      AND EXISTS(SELECT 1 FROM transfers WHERE ${samePair})`,category,transfer.outflow.id,transfer.id,...pair),
    touchLedger(db),
  ])
  if (!updated.meta.changes) throw new InputError('Transfer not found.',404)
}

export async function removeTransferLink(db:D1Database,transfer:Transfer,reject:boolean) {
  const pair = pairArgs(transfer)
  const statements:D1PreparedStatement[] = []
  if (reject) statements.push(sql(db,`INSERT OR IGNORE INTO rejected_transfers(inflow_entry_id,outflow_entry_id)
    SELECT ?,? FROM transfers WHERE ${samePair}`,transfer.inflow.id,transfer.outflow.id,...pair))
  await db.batch([
    ...statements,
    sql(db,`UPDATE entries SET kind='transaction',transfer_id=NULL,transaction_kind='standard' WHERE id IN (?,?) AND transfer_id=?
      AND EXISTS(SELECT 1 FROM transfers WHERE ${samePair})`,transfer.inflow.id,transfer.outflow.id,transfer.id,...pair),
    sql(db,`DELETE FROM transfers WHERE ${samePair}`,...pair),
    touchLedger(db),
  ])
}
