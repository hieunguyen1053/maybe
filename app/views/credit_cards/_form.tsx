import { date } from '../../models/application_record'
import { Field, MoneyField } from '../layouts/application'
import { accountFieldText, accountNumberType, ManualAccountForm, type AccountEditor } from '../accounts/_manual_form'

export function CreditCardForm({ originalCurrency, ...props }: AccountEditor & { originalCurrency:string }) {
  const { account, draft = {} } = props
  const details = JSON.parse(account?.details ?? '{}') as Record<string,unknown>
  const value = (key:string) => accountFieldText(draft[key] ?? details[key])
  const numberField = (name:string, label:string, placeholder:string, step?:string) => {
    const amount = value(name)
    return <Field name={`account[accountable_attributes][${name}]`} label={label} type={accountNumberType(amount)}
      value={amount} min={0} step={step} inputMode="decimal" placeholder={placeholder} />
  }
  const minimumPayment = value('minimum_payment')
  const expiration = value('expiration_date')
  let expirationType = 'date'
  if (expiration) try { date(expiration) } catch { expirationType = 'text' }
  return <ManualAccountForm {...props} accountableType="CreditCard">
    <hr class="border-tertiary my-4" />
    <div class="space-y-2">
      <div class="flex items-center gap-2">{numberField('available_credit','Available credit','10000')}</div>
      <div class="flex items-center gap-2">
        <MoneyField name="account[accountable_attributes][minimum_payment]" currencyName="account[accountable_attributes][currency]"
          label="Minimum payment" currency={originalCurrency} value={minimumPayment}
          rawValue={accountNumberType(minimumPayment)==='text'?minimumPayment:undefined} />
        {numberField('apr','APR','15.99','0.01')}
      </div>
      <div class="flex items-center gap-2">
        <Field name="account[accountable_attributes][expiration_date]" label="Expiration date" type={expirationType} value={expiration} />
        {numberField('annual_fee','Annual fee','99')}
      </div>
    </div>
  </ManualAccountForm>
}
