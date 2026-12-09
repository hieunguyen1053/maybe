import { decimal } from '../../lib/money'
import { date, InputError } from './application_record'
import { saveManualAccount, type ExistingManualAccount } from './account/manual_form'
import type { JobQueue } from '../jobs/dispatch'

function cardDecimal(value: string, label: string) {
  const parsed = decimal(value,label,2)
  if (parsed.abs().gte(100_000_000)) throw new InputError(`${label} is outside the supported range.`)
  return parsed.toFixed()
}

export const creditCardDetailParsers = {
  available_credit: (value:string) => cardDecimal(value,'Available credit'),
  minimum_payment: (value:string) => cardDecimal(value,'Minimum payment'),
  apr: (value:string) => cardDecimal(value,'APR'),
  expiration_date: date,
  annual_fee: (value:string) => cardDecimal(value,'Annual fee'),
}

export function saveCreditCard(db:D1Database,input:Record<string,unknown>,existing?:ExistingManualAccount,queue?:JobQueue) {
  return saveManualAccount(db,input,'credit_card',creditCardDetailParsers,existing,undefined,queue)
}
