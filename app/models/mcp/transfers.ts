import { z } from 'zod'
import { InputError } from '../application_record'
import { saveTransfer, transactionEntryId } from '../ledger'
import { changeTransferAccounts, findTransfer, removeTransferLink, updateTransferDetails, type Transfer } from '../transfer'
import { createTransferMatch, matchTransfer, transferMatchEntry } from '../transfer/matcher'
import { day, id, money, notes, pageInput, queryPage, requestId, type ToolRegistry } from './tools'

function serialize(transfer:Transfer) {
  const leg = ({transaction_id,id,account_id,account_name,amount,currency}:Transfer['inflow']) =>
    ({transaction_id:transaction_id??id,account_id,account_name,amount,currency})
  return {id:transfer.id,date:transfer.outflow.date,name:transfer.outflow.name,status:transfer.status,notes:transfer.notes,
    category_id:transfer.outflow.category_id,inflow:leg(transfer.inflow),outflow:leg(transfer.outflow)}
}

export function registerTransfers({db,env,familyId,register,createOnce}:ToolRegistry) {
  register('list_transfers','List transfers with their source and destination accounts.',z.object(pageInput),'read',(page)=>
    queryPage(db,page,`SELECT t.id,t.name,t.date,t.status,source.id AS from_account_id,destination.id AS to_account_id
      FROM transfers t JOIN ledger outgoing ON outgoing.transfer_id=t.id
        AND (outgoing.id=t.outflow_entry_id OR (t.outflow_entry_id IS NULL AND outgoing.amount_key>='10000000000000000000'))
      JOIN ledger incoming ON incoming.transfer_id=t.id AND incoming.id<>outgoing.id
        AND (incoming.id=t.inflow_entry_id OR (t.inflow_entry_id IS NULL AND incoming.amount_key<'10000000000000000000'))
      JOIN accounts source ON source.id=outgoing.account_id JOIN accounts destination ON destination.id=incoming.account_id
      WHERE source.family_id=? AND destination.family_id=? ORDER BY t.date DESC,t.id`,familyId,familyId))
  const record = z.object({transfer_id:id})
  register('get_transfer','Get the two legs and details of a transfer.',record,'read',async({transfer_id})=>serialize(await findTransfer(db,transfer_id)))
  register('create_transfer','Create a transfer between accounts, or match two existing transactions.',
    z.strictObject({request_id:requestId,transfer:z.discriminatedUnion('method',[
      z.strictObject({method:z.literal('new'),date:day,amount:money,from_account_id:id,to_account_id:id}),
      z.strictObject({method:z.literal('match'),source_transaction_id:id,target_transaction_id:id}),
      z.strictObject({method:z.literal('counterpart'),source_transaction_id:id,target_account_id:id}),
    ])}),'change',async(input)=>{
      const transferId=await createOnce('create_transfer',input,async(receipt)=>{
        const {transfer}=input
        if (transfer.method==='new') return saveTransfer(db,transfer,undefined,env.JOBS,receipt)
        const source=await transferMatchEntry(db,await transactionEntryId(db,transfer.source_transaction_id,familyId))
        if (transfer.method==='counterpart') return createTransferMatch(db,source,transfer.target_account_id,env.JOBS,receipt)
        const target=await transactionEntryId(db,transfer.target_transaction_id,familyId)
        return matchTransfer(db,source,target,env.JOBS,receipt)
      })
      return {id:transferId}
    })
  register('update_transfer','Update transfer details or its accounts, confirm a pending transfer, or reject a match.',
    record.extend({notes:notes.optional(),category_id:id.nullable().optional(),status:z.enum(['confirmed','rejected']).optional(),
      from_account_id:id.optional(),to_account_id:id.optional()}),
    'change',async({transfer_id,notes,category_id,status,from_account_id,to_account_id})=>{
      const transfer=await findTransfer(db,transfer_id)
      if (from_account_id!==undefined||to_account_id!==undefined) {
        if (notes!==undefined||category_id!==undefined||status!==undefined)
          throw new InputError('Change transfer accounts separately from editing details or status.')
        const currentFrom=transfer.outflow.account_id,currentTo=transfer.inflow.account_id
        await changeTransferAccounts(db,transfer,{currentFrom,currentTo,from:from_account_id??currentFrom,to:to_account_id??currentTo},env.JOBS)
        return serialize(await findTransfer(db,transfer_id))
      }
      if (status==='rejected') {
        if (notes!==undefined||category_id!==undefined) throw new InputError('Reject a transfer separately from editing its details.')
        await removeTransferLink(db,transfer,true)
        return {id:transfer_id,status}
      }
      await updateTransferDetails(db,transfer,{status,notes:notes??transfer.notes??undefined,
        category:category_id===undefined?transfer.outflow.category_id??undefined:category_id??undefined})
      return serialize(await findTransfer(db,transfer_id))
    })
  register('delete_transfer','Remove the transfer link and keep both underlying transactions.',record,'change',async({transfer_id})=>{
    await removeTransferLink(db,await findTransfer(db,transfer_id),false)
    return {deleted_id:transfer_id}
  })
}
