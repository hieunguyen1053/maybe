import { Buttonish, Icon } from '../../components/DS/buttonish'
import type { Account } from '../../models/ledger'
import { Field, Select } from '../layouts/application'
import { TransactionTypeTabs } from '../transactions/new'

export type TransferDraft = { from_account_id?: string; to_account_id?: string; date?: string; amount?: string }

export function TransferForm({ accounts, draft = {}, today, error }: {
  accounts: Account[]; draft?: TransferDraft; today: string; error?: string
}) {
  const options = accounts.map(({ id, name }) => ({ value:id, label:name }))
  return <form method="post" action="/transfers" data-turbo-frame="_top" class="space-y-4">
    {error && <div role="alert" class="text-destructive flex items-center gap-2"><Icon name="triangle-alert" size="sm" color="current" /><p class="text-sm">{error}</p></div>}
    <section><TransactionTypeTabs active="transfer" /></section>
    <section class="space-y-2">
      <Select name="transfer[from_account_id]" label="From" required placeholder="Select account" options={options} selected={draft.from_account_id} />
      <Select name="transfer[to_account_id]" label="To" required placeholder="Select account" options={options} selected={draft.to_account_id} />
      <Field name="transfer[amount]" label="Amount" type="number" inputMode="decimal" min={0} placeholder="100" step="0.00000001" value={draft.amount} required />
      <Field name="transfer[date]" label="Date" type="date" value={draft.date ?? today} max={today} required />
    </section>
    <section><Buttonish type="submit" classes="w-full justify-center">Create transfer</Buttonish></section>
  </form>
}
