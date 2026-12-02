import type { Child } from 'hono/jsx'
import { Buttonish, Dialog } from '../../components/DS/buttonish'
import { currencyOptions, Money } from '../../../lib/money'
import type { AccountableName } from '../../models/account/accountable'
import type { Account } from '../../models/ledger'
import { Field, MoneyField, Notice, Select } from '../layouts/application'

export type AccountEditor = {
  title:string; path:string; account?:Account; currency:string; balance?:string; returnTo?:string; draft?:Record<string,unknown>; error?:string
}

export function accountFieldText(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined
}

export function accountNumberType(value?:string) {
  if (!value) return 'number'
  try { return new Money(value).isFinite() ? 'number' : 'text' } catch { return 'text' }
}

export function ManualAccountForm({ title, path, account, currency, balance, returnTo, draft = {}, error, accountableType, children }:
  AccountEditor & { accountableType:AccountableName; children?:Child }) {
  const amount = accountFieldText(draft.balance ?? balance ?? '0')
  return <Dialog title={title}>
    <form method="post" action={account ? `${path}/${account.id}` : path} data-turbo="false" class="flex flex-col gap-4 justify-between grow text-primary">
      <div class="grow space-y-2">
        <Notice message={error} error />
        {account && <input type="hidden" name="_method" value="patch" />}
        {account && ['Loan','CreditCard','Vehicle'].includes(accountableType) &&
          <input type="hidden" name="account[accountable_attributes][id]" value={account.accountable_id} />}
        <input type="hidden" name="account[accountable_type]" value={accountableType} />
        <input type="hidden" name="account[return_to]" value={returnTo} />
        <Field name="account[name]" label="Account name" value={accountFieldText(draft.name ?? account?.name)} placeholder="Example account name" required />
        {accountNumberType(amount)==='text' ? <div class="grid gap-2 sm:grid-cols-2 sm:items-end">
          <Field name="account[balance]" label="Current balance" value={amount} inputMode="decimal" required />
          <Select name="account[currency]" label="Currency" options={currencyOptions()} selected={currency} />
        </div> : <MoneyField name="account[balance]" currencyName="account[currency]" label="Current balance" value={amount}
          currency={currency} required />}
        {children}
      </div>
      <Buttonish type="submit" classes="w-full justify-center">{account ? 'Update Account' : 'Create Account'}</Buttonish>
    </form>
  </Dialog>
}

export function AccountSubtypeField({account,draft,prompt,options}: {
  account?:Account; draft?:Record<string,unknown>; prompt:string; options:ReadonlyArray<readonly [string,string]>
}) {
  const subtype = accountFieldText(draft?.subtype ?? account?.subtype)
  return <div class="form-field">
    <label class="form-field__label" for="account_subtype">Subtype</label>
    <select id="account_subtype" class="form-field__input" name="account[subtype]" value={subtype ?? ''}>
      {!subtype && <option value="">{prompt}</option>}
      <option value="">None</option>
      {options.map(([value,label])=><option value={value} selected={value===subtype}>{label}</option>)}
      {subtype && !options.some(([value])=>value===subtype) && <option value={subtype} selected>{subtype}</option>}
    </select>
  </div>
}
