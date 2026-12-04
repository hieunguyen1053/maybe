import type { Entry } from './ledger'

export function isTransferTransaction({transaction_kind}:Pick<Entry,'transaction_kind'>) {
  return transaction_kind==='funds_movement' || transaction_kind==='cc_payment' || transaction_kind==='loan_payment'
}

export function transactionAccountChangeRestriction(entry: Pick<Entry, 'kind' | 'transfer_id' | 'transaction_kind'>) {
  if (entry.kind === 'transfer' || entry.transfer_id) return 'Use Change accounts on the transfer.'
  if (entry.kind !== 'transaction' || isTransferTransaction(entry)) return 'Only income and expense transactions can change accounts.'
}
