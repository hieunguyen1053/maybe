import { Buttonish, Dialog } from '../../components/DS/buttonish'
import type { Account, Category, Entry, Merchant, Tag } from '../../models/ledger'
import { Field, MoneyField, Notice, Select, accountOptions, itemOptions } from '../layouts/application'

export function TransactionAccountModal({ entry, accounts, error }: {
  entry: Pick<Entry, 'id' | 'account_id' | 'currency'> & { account_name: string }
  accounts: Account[]; error?: string
}) {
  return <Dialog title="Change account"><div class="space-y-4">
    <p class="text-sm text-secondary">Current account · {entry.account_name}</p>
    <Notice message={error} error />
    {accounts.length ? <form method="post" action={`/transactions/${entry.id}/account`} data-turbo-frame="_top" class="space-y-4">
      <input type="hidden" name="current_account_id" value={entry.account_id} />
      <Select label="New account" name="account_id" options={accountOptions(accounts)} placeholder="Select an account" required />
      <Buttonish type="submit">Save</Buttonish>
    </form> : !error && <p class="text-sm text-secondary">No other active {entry.currency} accounts are available.</p>}
  </div></Dialog>
}

export function TransactionShow({ entry, categories, tags, merchants, selectedTags, todayDate }: {
  entry: Entry & { account_name: string }; categories: Category[]; tags: Tag[]; merchants: Merchant[]
  selectedTags: string[]; todayDate: string
}) {
  const action=`/transactions/${entry.id}`
  const oneTime=entry.transaction_kind==='one_time'
  const oneTimeName=entry.amount.startsWith('-')?'Income':'Expense'
  return <div class="space-y-4">
    <details class="group" open><summary class="px-3 py-2 bg-surface rounded-xl text-sm font-medium">Overview</summary>
      <form method="post" action={action} data-controller="auto-submit-form" class="grid gap-3 pt-3">
        <input type="hidden" name="_method" value="patch" />
        <Field label="Name" name="name" value={entry.name} data-auto-submit-form-target="auto" />
        <Field label="Date" name="date" type="date" value={entry.date} max={todayDate} data-auto-submit-form-target="auto" />
        <Select label="Type" name="nature" selected={entry.amount.startsWith('-')?'income':'expense'} data-auto-submit-form-target="auto"
          options={[{value:'expense',label:'Expense'},{value:'income',label:'Income'}]} />
        <MoneyField label="Amount" name="amount" currencyName="currency" value={entry.amount.replace('-','')}
          currency={entry.currency} autoSubmit />
        <Select label="Category" name="category_id" placeholder="(uncategorized)" options={itemOptions(categories)} selected={entry.category_id}
          data-auto-submit-form-target="auto" />
      </form>
    </details>
    <details class="group"><summary class="px-3 py-2 bg-surface rounded-xl text-sm font-medium">Details</summary>
      <div class="flex items-center justify-between gap-3 pt-3">
        <div class="grid gap-1"><span class="text-sm font-medium">Account</span><span class="text-sm">{entry.account_name}</span></div>
        <Buttonish href={`${action}/account/edit`} frame="modal" variant="outline">Change account</Buttonish>
      </div>
      <form method="post" action={action} data-controller="auto-submit-form" class="grid gap-3 pt-3">
        <input type="hidden" name="_method" value="patch" />
        <Select label="Merchant" name="merchant_id" placeholder="(none)" options={itemOptions(merchants)} selected={entry.merchant_id}
          data-auto-submit-form-target="auto" />
        <input type="hidden" name="tag_ids_present" value="1" />
        <label class="grid gap-1.5"><span class="text-sm font-medium">Tags</span>
          <select class="form-field__input h-40" name="tag_ids" multiple data-auto-submit-form-target="auto">
            {tags.map((tag)=><option value={tag.id} selected={selectedTags.includes(tag.id)}>{tag.name}</option>)}
          </select>
        </label>
        <label class="grid gap-1.5"><span class="text-sm font-medium">Notes</span>
          <textarea class="form-field__input" name="notes" rows={5} placeholder="Enter a note" data-auto-submit-form-target="auto">{entry.notes ?? ''}</textarea>
        </label>
      </form>
    </details>
    <details class="group"><summary class="px-3 py-2 bg-surface rounded-xl text-sm font-medium">Settings</summary>
      <div class="space-y-3 pt-3">
        <form method="post" action={action} data-controller="auto-submit-form" class="p-3">
          <input type="hidden" name="_method" value="patch" /><input type="hidden" name="excluded_default" value="0" />
          <label class="flex items-center justify-between gap-4 cursor-pointer"><span class="text-sm">Exclude from reports and budgeting</span>
            <input type="checkbox" name="excluded" value="1" checked={Boolean(entry.excluded)} data-auto-submit-form-target="auto" />
          </label>
        </form>
        <form method="post" action={action} data-controller="auto-submit-form" class="p-3">
          <input type="hidden" name="_method" value="patch" /><input type="hidden" name="transaction_kind_default" value="standard" />
          <label class="flex items-center justify-between gap-4 cursor-pointer"><span class="text-sm">One-time {oneTimeName}</span>
            <input type="checkbox" name="entry[entryable_attributes][kind]" value="one_time" checked={oneTime}
              data-auto-submit-form-target="auto" />
          </label>
        </form>
        <div class="flex items-center justify-between gap-4 p-3"><div class="text-sm space-y-1">
          <h4 class="text-primary">Transfer or Debt Payment?</h4>
          <p class="text-secondary">Mark money movement between accounts.</p></div>
          <Buttonish href={`${action}/transfer_match/new`} frame="modal" variant="outline" icon="arrow-right-left">Open matcher</Buttonish>
        </div>
        <form method="post" action={action} class="flex justify-end p-3"
          data-turbo-confirm={JSON.stringify({title:'Delete transaction?',body:'This action cannot be undone.',confirmText:'Delete transaction',variant:'destructive'})}>
          <input type="hidden" name="_method" value="delete" />
          <button class="danger" type="submit">Delete transaction</button>
        </form>
      </div>
    </details>
  </div>
}
