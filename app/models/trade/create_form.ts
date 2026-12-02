import { currency, decimal } from '../../../lib/money'
import { InputError } from '../application_record'
import { getAccount, saveTrade, saveTransaction, saveTransfer } from '../ledger'
import type { JobQueue } from '../../jobs/dispatch'

export const activityTypes = [
  {value:'buy',label:'Buy'}, {value:'sell',label:'Sell'}, {value:'deposit',label:'Deposit'},
  {value:'withdrawal',label:'Withdrawal'}, {value:'interest',label:'Interest'},
] as const

export type ActivityType = typeof activityTypes[number]['value']
export type TradeDraft = {
  type:ActivityType;currency:string;date:string;qty?:string;price?:string;amount?:string
  security?:string;ticker?:string;exchange?:string;transferAccount?:string;accountId?:string
}

export function activityType(value:string|undefined) {
  return activityTypes.find((type)=>type.value===value)?.value
}

export async function createTradeActivity(db:D1Database,model:TradeDraft,queue?:JobQueue) {
  const account = await getAccount(db,model.accountId)
  if (!['investment','crypto'].includes(account.type)) throw new InputError('Select an investment or crypto account.')
  const code = currency(model.currency||account.currency)
  if (model.type==='buy'||model.type==='sell') {
    await saveTrade(db,{account_id:account.id,side:model.type,date:model.date,currency:code,quantity:model.qty,price:model.price,
      security_id:model.security,ticker:model.ticker,exchange:model.exchange},queue)
  } else if ((model.type==='deposit'||model.type==='withdrawal')&&model.transferAccount) {
    const withdrawal=model.type==='withdrawal'
    await saveTransfer(db,{from_account_id:withdrawal?account.id:model.transferAccount,to_account_id:withdrawal?model.transferAccount:account.id,
      date:model.date,amount:model.amount},undefined,queue)
  } else {
    const amount=decimal(model.amount).times(model.type==='withdrawal'?1:-1)
    const name=model.type==='interest'?'Interest payment':amount.lt(0)?`Deposit to ${account.name}`:`Withdrawal from ${account.name}`
    await saveTransaction(db,{account_id:account.id,name,date:model.date,currency:code,amount:amount.toFixed()},undefined,{queue})
  }
  return account.id
}
