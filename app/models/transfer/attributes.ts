import type { Account } from '../ledger'

export function transferPaymentKind(type: string, classification: string) {
  return type === 'loan' ? 'loan_payment' : classification === 'liability' ? 'cc_payment' : 'funds_movement'
}

export function transferNames(fromName: string, to: Pick<Account, 'name' | 'classification'>) {
  const prefix = to.classification === 'liability' ? 'Payment' : 'Transfer'
  return { outflow:`${prefix} to ${to.name}`, inflow:`${prefix} from ${fromName}` }
}
