import { z } from 'zod'
import { Money } from '../../../lib/money'
import { InputError, touchLedger } from '../application_record'
import { deleteOrdinaryTransactions, prepareTransactionWrite, saveTransaction, serializeTransaction, transactionDetail, transactionEntryId } from '../ledger'
import { commitAccountWrites } from '../sync'
import { currencyCode, day, id, money, name, notes, requestId, type ToolRegistry } from './tools'

const transactionFields = {
  date: day,
  name,
  amount: money.refine((value)=>new Money(value).gt(0),'Enter a positive amount.'),
  classification: z.enum(['income','expense']),
  notes: notes.optional(),
  excluded: z.boolean().optional(),
  category_id: id.nullable().optional(),
  merchant_id: id.nullable().optional(),
  tag_ids: z.array(id).max(100).optional(),
}
const selection = {transaction_id:id.optional(),transaction_ids:z.array(id).min(1).max(100).optional()}

function transactionIds({transaction_id,transaction_ids}:z.output<z.ZodObject<typeof selection>>) {
  if ((transaction_id===undefined)===(transaction_ids===undefined))
    throw new InputError('Provide either transaction_id or transaction_ids.')
  return [...new Set(transaction_ids??[transaction_id!])]
}

export function registerTransactions({db,env,familyId,register,createOnce}:ToolRegistry) {
  async function lookup(transactionId:string) {
    const entryId=await transactionEntryId(db,transactionId,familyId)
    return transactionDetail(db,entryId,familyId)
  }
  async function ordinary(ids:string[]) {
    const entries = await Promise.all(ids.map(lookup))
    if (entries.some((entry)=>entry.kind!=='transaction'||entry.transfer_id))
      throw new InputError('Use the transfer tools to change matched transfers.',409)
    return entries
  }

  register('get_transaction','Get a transaction and its account and label IDs.',z.object({transaction_id:id}),'read',async(input)=>{
    const entry = await lookup(input.transaction_id)
    return {...serializeTransaction(entry),amount:new Money(entry.amount).abs().toFixed(),transfer_id:entry.transfer_id,excluded:Boolean(entry.excluded)}
  })
  register('create_transaction','Create a single income or expense transaction.',z.strictObject({
    ...transactionFields,account_id:id,currency:currencyCode.optional(),request_id:requestId,
  }),'create',async(input)=>{
    const entryId = await createOnce('create_transaction',input,(receipt)=>saveTransaction(db,{...input,nature:input.classification},
      undefined,{familyId,queue:env.JOBS,receipt}))
    const entry=await transactionDetail(db,entryId,familyId)
    return {id:entry.transaction_id??entry.id}
  })
  register('update_transaction','Update one transaction or apply common fields to several. Use account_id to move a single transaction.',
    z.strictObject({...z.object(transactionFields).partial().shape,...selection,account_id:id.optional()}),'change',
    async({transaction_id,transaction_ids,classification,...changes})=>{
      const ids = transactionIds({transaction_id,transaction_ids})
      if (!Object.values(changes).some((value)=>value!==undefined) && classification===undefined)
        throw new InputError('Provide at least one field to update.')
      if (transaction_ids && (changes.account_id!==undefined || changes.amount!==undefined || changes.name!==undefined || classification!==undefined))
        throw new InputError('For a batch update, choose only date, notes, category, merchant, tags, or exclusion.')
      const entries = await ordinary(ids)
      const prepared = await Promise.all(entries.map((entry)=>prepareTransactionWrite(db,{...changes,nature:classification??(changes.amount===undefined?undefined:new Money(entry.amount).isNegative()?'income':'expense')},entry.id,
        {familyId,queue:env.JOBS,allowAccountChange:true,ordinaryOnly:true})))
      await commitAccountWrites(db,[...prepared.flatMap(({statements})=>statements),touchLedger(db)],
        prepared.flatMap(({accountIds})=>accountIds),env.JOBS)
      return {transaction_ids:ids}
    })
  register('delete_transaction','Permanently delete one or more ordinary transactions by ID.',z.strictObject(selection),'change',async(input)=>{
    const ids=transactionIds(input)
    await deleteOrdinaryTransactions(db,await ordinary(ids),env.JOBS)
    return {deleted_transaction_ids:ids}
  })
}
