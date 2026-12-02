import type { Entry } from './ledger'

export function isTransferTransaction({transaction_kind}:Pick<Entry,'transaction_kind'>) {
  return transaction_kind==='funds_movement' || transaction_kind==='cc_payment' || transaction_kind==='loan_payment'
}
