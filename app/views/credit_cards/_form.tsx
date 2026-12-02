import { date } from '../../models/application_record'
import { Field } from '../layouts/application'
import { accountFieldText, accountNumberType, ManualAccountForm, type AccountEditor } from '../accounts/_manual_form'

export function CreditCardForm(props: AccountEditor) {
  const { account, draft = {} } = props
  const details = JSON.parse(account?.details ?? '{}') as Record<string,unknown>
  const value = (key:string) => accountFieldText(draft[key] ?? details[key])
  const numberField = (name:string, label:string, placeholder:string) => {
    const amount = value(name)
    return <Field name={`account[accountable_attributes][${name}]`} label={label} type={accountNumberType(amount)}
      value={amount} min={0} step="0.01" inputMode="decimal" placeholder={placeholder} />
  }
  const expiration = value('expiration_date')
  let expirationType = 'date'
  if (expiration) try { date(expiration) } catch { expirationType = 'text' }
  return <ManualAccountForm {...props} accountableType="CreditCard">
    <hr class="border-tertiary my-4" />
    {numberField('available_credit','Available credit','10000')}
    <div class="grid gap-2 sm:grid-cols-2">
      {numberField('minimum_payment','Minimum payment','100')}
      {numberField('apr','APR','15.99')}
    </div>
    <div class="grid gap-2 sm:grid-cols-2">
      <Field name="account[accountable_attributes][expiration_date]" label="Expiration date" type={expirationType} value={expiration} />
      {numberField('annual_fee','Annual fee','99')}
    </div>
  </ManualAccountForm>
}
