import { Buttonish, Dialog, Icon, type IconName } from '../../components/DS/buttonish'
import type { Account, Category, Tag } from '../../models/ledger'
import { MoneyField } from '../layouts/application'

export function TransactionTypeTabs({ active, account }: { active: 'income' | 'expense' | 'transfer'; account?: string }) {
  const suffix = account ? '&account_id=' + encodeURIComponent(account) : ''
  const tabs: { kind: typeof active; label: string; url: string; icon: IconName }[] = [
    { kind: 'expense', label: 'Expense', url: '/transactions/new?nature=outflow' + suffix, icon: 'minus-circle' },
    { kind: 'income', label: 'Income', url: '/transactions/new?nature=inflow' + suffix, icon: 'plus-circle' },
    { kind: 'transfer', label: 'Transfer', url: '/transfers/new', icon: 'arrow-right-left' },
  ]
  return <fieldset class="bg-surface-inset rounded-lg p-1 grid grid-flow-col justify-stretch gap-x-2">
    {tabs.map(({ label, url, kind, icon }) => <a href={url} data-turbo-frame="modal"
      class={`flex px-4 py-1 rounded-lg items-center space-x-2 justify-center text-sm ${active === kind ? 'bg-container text-primary shadow-sm' : 'hover:bg-container text-subdued hover:text-primary hover:shadow-sm'}`}>
      <Icon name={icon} /><span>{label}</span>
    </a>)}
  </fieldset>
}

export function NewTransaction({ accounts, categories, tags, account, nature, error, input = {}, todayDate, minimumDate, defaultCurrency }: {
  accounts: Account[]; categories: Category[]; tags: Tag[]; account?: string; nature: 'outflow' | 'inflow'
  error?: string; input?: Record<string, unknown>; todayDate: string; minimumDate: string; defaultCurrency: string
}) {
  const isIncome = nature === 'inflow'
  return <Dialog title="New transaction">
    <form method="post" action="/transactions" class="space-y-4" data-turbo-frame="_top">
      {error && <div class="flex items-center gap-2" role="alert"><Icon name="circle-alert" size="sm" color="current" />
        <p class="text-destructive text-sm">{error}</p></div>}
      <section><TransactionTypeTabs active={isIncome ? 'income' : 'expense'} account={account} />
        <input type="hidden" name="entry[nature]" value={nature} />
        <input type="hidden" name="entry[entryable_type]" value="Transaction" />
      </section>
      <section class="space-y-2">
        <div class="form-field"><label class="form-field__label" for="entry_name">Description</label>
          <input class="form-field__input" id="entry_name" name="entry[name]" placeholder="Describe transaction" value={String(input.name ?? '')} required /></div>
        {account ? <input type="hidden" name="entry[account_id]" value={account} /> :
          <div class="form-field"><label class="form-field__label" for="entry_account_id">Account</label>
            <select class="form-field__input text-ellipsis" id="entry_account_id" name="entry[account_id]" required><option value="">Select an Account</option>
              {accounts.filter((a) => a.status==='active').map((a) => <option value={a.id} selected={input.account_id === a.id}>{a.name}</option>)}</select></div>}
        <MoneyField name="entry[amount]" currencyName="entry[currency]" label="Amount" value={String(input.amount ?? '')}
          rawValue={error&&typeof input.amount==='string'?input.amount:undefined} currency={defaultCurrency} required />
        <div class="form-field"><label class="form-field__label" for="entry_entryable_attributes_category_id">Category</label>
          <select class="form-field__input" id="entry_entryable_attributes_category_id" name="entry[entryable_attributes][category_id]">
            <option value="">Select a Category</option>{categories.filter((c) => c.classification === (isIncome ? 'income' : 'expense'))
              .map((item) => <option value={item.id} selected={input.category_id === item.id}>{item.name}</option>)}</select></div>
        <div class="form-field"><label class="form-field__label" for="entry_date">Date</label>
          <input class="form-field__input" id="entry_date" type="date" name="entry[date]" value={String(input.date ?? todayDate)} min={minimumDate} max={todayDate} required /></div>
      </section>
      <details class="group"><summary class="px-3 py-2 rounded-xl cursor-pointer flex items-center justify-between bg-surface">
        <span class="text-sm text-primary font-medium">Details</span><Icon name="chevron-down" /></summary>
        <div class="mt-2 space-y-2"><div class="form-field h-40"><label for="entry_tags" class="form-field__label">Tags</label>
          <select id="entry_tags" class="form-field__input" name="entry[entryable_attributes][tag_ids][]" multiple>
            <option value="">(none)</option>{tags.map((tag) => <option value={tag.id}
              selected={Array.isArray(input.tag_ids)&&input.tag_ids.includes(tag.id)}>{tag.name}</option>)}</select></div>
          <div class="form-field"><label class="form-field__label" for="entry_notes">Notes</label>
            <textarea class="form-field__input" id="entry_notes" name="entry[notes]" rows={5} placeholder="Enter a note">{String(input.notes ?? '')}</textarea></div></div>
      </details>
      <section><Buttonish type="submit" classes="w-full justify-center">Add transaction</Buttonish></section>
    </form>
  </Dialog>
}
