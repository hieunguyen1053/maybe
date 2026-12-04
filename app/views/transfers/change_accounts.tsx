import { Buttonish } from '../../components/DS/buttonish'
import type { Transfer } from '../../models/transfer'
import { Select } from '../layouts/application'

export type TransferAccountDraft = { from?:string; to?:string }
type AccountOption = { id:string; name:string; currency:string }

export function TransferAccountsForm({ transfer, fromAccounts, toAccounts, draft }: {
  transfer:Transfer; fromAccounts:AccountOption[]; toAccounts:AccountOption[]; draft?:TransferAccountDraft
}) {
  const options = (accounts:AccountOption[]) => accounts.map(({id,name,currency}) => ({value:id,label:`${name} · ${currency}`}))
  const from = fromAccounts.find(({id}) => id === draft?.from)?.id ?? transfer.outflow.account_id
  const to = toAccounts.find(({id}) => id === draft?.to)?.id ?? transfer.inflow.account_id

  return <form method="post" action={`/transfers/${transfer.id}/accounts`} data-turbo-frame="_top" class="space-y-4">
    <input type="hidden" name="transfer[current_from_account_id]" value={transfer.outflow.account_id} />
    <input type="hidden" name="transfer[current_to_account_id]" value={transfer.inflow.account_id} />
    <Select name="transfer[from_account_id]" label="From" options={options(fromAccounts)} selected={from} required />
    <Select name="transfer[to_account_id]" label="To" options={options(toAccounts)} selected={to} required />
    <Buttonish type="submit">Save</Buttonish>
  </form>
}
