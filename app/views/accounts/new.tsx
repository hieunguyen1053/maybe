import { Buttonish, Dialog, FilledIcon, type IconName } from '../../components/DS/buttonish'
import type { Account } from '../../models/ledger'
import { accountDetailFields, accountDetailName, accountables } from '../../models/account/accountable'
import { currencyOptions } from '../../../lib/money'

const itemClass = 'flex items-center gap-4 w-full text-center focus:outline-hidden hover:bg-surface-hover focus:bg-surface-hover fg-primary border border-transparent block px-2 rounded-lg p-2'
export function AccountTypePicker({ classification, returnTo }: { classification?: string; returnTo?: string }) {
  const tail = returnTo ? '&return_to=' + encodeURIComponent(returnTo) : ''
  return <Dialog title="New account">
    <div class="text-sm">{accountables.filter((account) => !classification || account.classification === classification).map((account) =>
      <a href={`/${account.path}/new?step=method_select${tail}`} class={itemClass} data-turbo-frame="modal">
        <FilledIcon icon={account.icon as IconName} />{account.singular}
      </a>)}
      {!returnTo && <a class={itemClass} href="/imports/new?type=AccountImport" data-turbo-frame="modal"><FilledIcon icon="download" />Import accounts</a>}
    </div>
  </Dialog>
}

export function AccountMethodPicker({ item, returnTo }: { item: typeof accountables[number]; returnTo?: string }) {
  return <Dialog title="Add account">
    <div class="text-sm"><a href={`/${item.path}/new${returnTo ? '?return_to=' + encodeURIComponent(returnTo) : ''}`} class={itemClass} data-turbo-frame="modal">
      <FilledIcon icon="plus" /><span>Add manually</span>
    </a></div>
  </Dialog>
}

const subtypes: Partial<Record<Account['type'], [string, string][]>> = {
  depository: [['checking', 'Checking'], ['savings', 'Savings'], ['hsa', 'Health Savings Account'], ['cd', 'Certificate of Deposit'], ['money_market', 'Money Market']],
  investment: [['brokerage', 'Brokerage'], ['pension', 'Pension'], ['retirement', 'Retirement'], ['401k', '401(k)'],
    ['roth_401k', 'Roth 401(k)'], ['529_plan', '529 Plan'], ['hsa', 'Health Savings Account'], ['mutual_fund', 'Mutual Fund'],
    ['ira', 'Traditional IRA'], ['roth_ira', 'Roth IRA'], ['angel', 'Angel']],
  property: [['single_family_home','Single Family Home'],['multi_family_home','Multi-Family Home'],['condominium','Condominium'],
    ['townhouse','Townhouse'],['investment_property','Investment Property'],['second_home','Second Home']],
  loan: [['mortgage','Mortgage'],['student','Student Loan'],['auto','Auto Loan'],['other','Other Loan']],
}

export function AccountForm({ item, account, balance, returnTo }: {
  item: typeof accountables[number]; account?: Account; balance?: string; returnTo?: string
}) {
  const url = `/${item.path}${account ? '/' + account.id : ''}`
  const options = subtypes[item.type]
  const details = account?.details ? JSON.parse(account.details) as Record<string, string> : {}
  const fields = accountDetailFields[item.type] ?? []
  return <Dialog title={account ? 'Edit ' + account.name : 'New ' + item.singular.toLowerCase()}>
    <form method="post" action={url} data-turbo="false" class="flex flex-col gap-4 justify-between grow text-primary">
      <div class="grow space-y-2">
        {account && <input type="hidden" name="_method" value="patch" />}
        <input type="hidden" name="account[accountable_type]" value={item.type} />
        <input type="hidden" name="account[return_to]" value={returnTo} />
        <div class="form-field"><label class="form-field__label" for="account_name">Account name</label>
          <input id="account_name" class="form-field__input" name="account[name]" placeholder="Enter account name" value={account?.name} required /></div>
        <div class="form-field"><label class="form-field__label" for="account_balance">Current balance</label>
          <div class="flex items-center gap-2">
            <input id="account_balance" class="form-field__input" name="account[balance]" inputmode="decimal" value={balance ?? '0'} required />
            {account ? <span>{account.currency}</span> : <select class="form-field__input max-w-48" aria-label="Currency" name="account[currency]">
              {currencyOptions().map((option)=><option value={option.value} selected={option.value==='VND'}>{option.label}</option>)}
            </select>}
          </div>
        </div>
        {options && <div class="form-field"><label class="form-field__label" for="account_subtype">Subtype</label>
          <select id="account_subtype" class="form-field__input" name="account[subtype]"><option value="">(none)</option>
            {options.map(([value, name]) => <option value={value} selected={account?.subtype === value}>{name}</option>)}</select></div>}
        {!!fields.length && <details class="group"><summary class="px-3 py-2 rounded-xl cursor-pointer bg-surface text-sm font-medium">Additional details</summary>
          <div class="grid gap-2 sm:grid-cols-2 mt-2">{fields.map((field) => {
            const name = accountDetailName(field)
            const id = 'account_detail_' + field.key
            return <div class="form-field"><label class="form-field__label" for={id}>{field.label}</label>
              {field.options ? <select class="form-field__input" name={name} id={id}><option value="">(none)</option>
                {field.options.map(([value,label]) => <option value={value} selected={details[field.key] === value}>{label}</option>)}</select>
                : <input class="form-field__input" name={name} id={id} type={field.type ?? 'text'}
                  step={field.type === 'number' ? 'any' : undefined} value={details[field.key]} />}</div>
          })}</div>
        </details>}
      </div>
      <input class="form-field__submit" type="submit" value="Save" />
    </form>
  </Dialog>
}
