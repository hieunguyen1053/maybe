import { Buttonish, Dialog } from '../../components/DS/buttonish'
import { Toggle } from '../../components/DS/toggle'
import { Money } from '../../../lib/money'
import { TransactionHeader } from './_header'
import type { Account, Category, Entry, Merchant, Tag } from '../../models/ledger'
import { isTransferTransaction, transactionAccountChangeRestriction } from '../../models/transaction'
import { Field, MoneyField, Notice, Select, accountOptions, itemOptions, resourceDeletionConfirm } from '../layouts/application'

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

export type TransactionDraft = Record<string,string|string[]|undefined>
export const transactionErrorId = (id:string)=>`transaction_error_${id}`

export function TransactionShow({ entry, accounts, categories, tags, merchants, selectedTags, todayDate, locale, draft, error }: {
  entry: Entry & { account_name: string }; accounts:Account[];categories: Category[]; tags: Tag[]; merchants: Merchant[]
  selectedTags:string[];todayDate:string;locale?:string;draft?:TransactionDraft;error?:string
}) {
  const action = `/transactions/${entry.id}`
  const transfer = isTransferTransaction(entry)
  const nature = draft?.nature??(entry.amount.startsWith('-')?'inflow':'outflow')
  const oneTime = (draft?.transaction_kind??entry.transaction_kind)==='one_time'
  const oneTimeName = nature==='inflow'||nature==='income'?'Income':'Expense'
  const excluded = draft?.excluded===undefined?Boolean(entry.excluded):draft.excluded==='1'
  const value = (field:string,fallback:string|null='')=>typeof draft?.[field]==='string'?String(draft[field]):fallback??''
  const nested = <><input type="hidden" name="entry[entryable_type]" value="Transaction" />
    <input type="hidden" name="entry[entryable_attributes][id]" value={entry.transaction_id??entry.id} /></>
  const tagsInForm = Array.isArray(draft?.tag_ids)?draft.tag_ids:selectedTags
  const displayedAccounts = itemOptions(accounts)
  if (!accounts.some(({ id }) => id === entry.account_id)) displayedAccounts.push({value:entry.account_id,label:entry.account_name})
  const summary = 'cursor-pointer px-3 py-2 rounded-xl bg-surface text-sm font-medium'
  const auto = {'data-auto-submit-form-target':'auto'}

  return <Dialog title={entry.name} header={<TransactionHeader entry={entry} locale={locale} />} variant="drawer">
    <div class="space-y-4">
      <div id={transactionErrorId(entry.id)} aria-live="polite"><Notice message={error} error /></div>
      <details open><summary class={summary}>Overview</summary>
        <form method="post" action={action} data-controller="auto-submit-form" class="space-y-2 pt-3 pb-4">
          <input type="hidden" name="_method" value="patch" />
          {nested}
          <Field label="Name" name="entry[name]" value={value('name',entry.name)} required {...auto} />
          <Field label="Date" name="entry[date]" type="date" value={value('date',entry.date)} max={todayDate} required {...auto} />
          {!transfer&&<><div class="grid grid-cols-[1fr_2fr] gap-2">
            <Select label="Type" name="entry[nature]" selected={String(nature)}
              options={[{value:'outflow',label:'Expense'},{value:'inflow',label:'Income'}]} {...auto} />
            <MoneyField label="Amount" name="entry[amount]" currencyName="entry[currency]" value={new Money(entry.amount).abs().toFixed()}
              rawValue={typeof draft?.amount==='string'?draft.amount:undefined} currency={entry.currency} min={0} required autoSubmit />
          </div>
          <Select label="Category" name="entry[entryable_attributes][category_id]" placeholder="Uncategorized"
            options={itemOptions(categories)} selected={value('category_id',entry.category_id)} {...auto} />
          </>}
        </form>
      </details>
      <details><summary class={summary}>Details</summary>
        <form method="post" action={action} data-controller="auto-submit-form" class="space-y-2 pt-3 pb-4">
          <input type="hidden" name="_method" value="patch" />
          {nested}
          {!transfer&&<><div class="flex items-end gap-2"><div class="min-w-0 grow">
            <Select label="Account" name="entry[account]" options={displayedAccounts} selected={entry.account_id} disabled />
          </div>{!transactionAccountChangeRestriction(entry) &&
            <Buttonish href={`${action}/account/edit`} frame="modal" variant="outline">Change account</Buttonish>}
          </div>
          <Select label="Merchant" name="entry[entryable_attributes][merchant_id]" placeholder="(none)"
            options={itemOptions(merchants)} selected={value('merchant_id',entry.merchant_id)} {...auto} />
          <input type="hidden" name="entry[entryable_attributes][tag_ids][]" value="" />
          <label class="grid gap-1.5"><span class="text-sm font-medium">Tags</span>
            <select class="form-field__input h-40" name="entry[entryable_attributes][tag_ids][]" multiple {...auto}>
              <option value="">(none)</option>
              {tags.map((tag)=><option value={tag.id} selected={tagsInForm.includes(tag.id)}>{tag.name}</option>)}
            </select>
          </label>
          </>}
          <label class="grid gap-1.5"><span class="text-sm font-medium">Notes</span>
            <textarea class="form-field__input" name="entry[notes]" rows={5} placeholder="Enter a note" {...auto}>{value('notes',entry.notes)}</textarea>
          </label>
        </form>
      </details>
      <details><summary class={summary}>Settings</summary>
        <div class="space-y-3 pt-3">
          <form method="post" action={action} data-controller="auto-submit-form" class="flex items-center justify-between gap-4 p-3">
            <input type="hidden" name="_method" value="patch" />
            <div class="text-sm space-y-1"><h4 class="text-primary">Exclude</h4>
              <p class="text-secondary">Excluded transactions will be removed from budgeting calculations and reports.</p></div>
            <Toggle id={`excluded_entry_${entry.id}`} name="entry[excluded]" label="Exclude from reports and budgeting" input={{checked:excluded,...auto}} />
          </form>
          <form method="post" action={action} data-controller="auto-submit-form" class="flex items-center justify-between gap-4 p-3">
            <input type="hidden" name="_method" value="patch" />
            {nested}
            <div class="text-sm space-y-1"><h4 class="text-primary">One-time {oneTimeName}</h4>
              <p class="text-secondary">One-time transactions will be excluded from certain budgeting calculations and reports.</p></div>
            <Toggle id={`kind_entry_${entry.id}`} name="entry[entryable_attributes][kind]" label={`One-time ${oneTimeName}`}
              checkedValue="one_time" uncheckedValue="standard" input={{checked:oneTime,...auto}} />
          </form>
          <div class="flex items-center justify-between gap-4 p-3"><div class="text-sm space-y-1">
            <h4 class="text-primary">Transfer or Debt Payment?</h4>
            <p class="text-secondary">Transfers and payments are special types of transactions that indicate money movement between 2 accounts.</p></div>
            <Buttonish href={`${action}/transfer_match/new`} frame="modal" variant="outline" icon="arrow-right-left">Open matcher</Buttonish>
          </div>
          <form method="post" action={action} data-turbo-frame="_top" class="flex items-center justify-between gap-2 p-3"
            data-turbo-confirm={resourceDeletionConfirm('transaction')}>
            <input type="hidden" name="_method" value="delete" />
            <div class="text-sm space-y-1"><h4 class="text-primary">Delete transaction</h4>
              <p class="text-secondary">This action cannot be undone.</p></div>
            <button class="button-secondary text-destructive" type="submit">Delete transaction</button>
          </form>
        </div>
      </details>
    </div>
  </Dialog>
}
