import { first, InputError, optional, sql, touchLedger } from './application_record'
import { labelIdLength, transferEntries } from './ledger'

type TransferRecord = {id:string; notes:string|null; status:'pending'|'confirmed'; inflow_entry_id:string|null; outflow_entry_id:string|null}
export type TransferLeg = Awaited<ReturnType<typeof transferEntries>>[number]
export type Transfer = TransferRecord & {inflow:TransferLeg;outflow:TransferLeg}

export async function findTransfer(db:D1Database,id:string):Promise<Transfer> {
  const [transfer,entries] = await Promise.all([
    first<TransferRecord>(db,'SELECT id,notes,status,inflow_entry_id,outflow_entry_id FROM transfers WHERE id=?',id),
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
