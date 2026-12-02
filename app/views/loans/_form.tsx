import { loanRateTypes, loanSubtypes } from '../../models/loan'
import { Field, MoneyField, Select } from '../layouts/application'
import { accountFieldText, accountNumberType, ManualAccountForm, type AccountEditor } from '../accounts/_manual_form'

export function LoanForm({ originalCurrency, ...props }: AccountEditor & { originalCurrency:string }) {
  const { account, draft = {} } = props
  const details = JSON.parse(account?.details ?? '{}') as Record<string,unknown>
  const initial = accountFieldText(draft.initial_balance ?? details.initial_balance)
  const interest = accountFieldText(draft.interest_rate ?? details.interest_rate)
  const term = accountFieldText(draft.term_months ?? details.term_months)
  return <ManualAccountForm {...props} accountableType="Loan">
    <Select name="account[subtype]" label="Subtype" options={loanSubtypes} placeholder="(none)" selected={accountFieldText(draft.subtype ?? account?.subtype)} />
    <hr class="border-tertiary my-4" />
    <MoneyField name="account[accountable_attributes][initial_balance]" currencyName="account[accountable_attributes][currency]"
      label="Original loan balance" currency={originalCurrency} value={initial}
      rawValue={accountNumberType(initial)==='text'?initial:undefined} required />
    <div class="grid gap-2 grid-cols-2">
      <Field name="account[accountable_attributes][interest_rate]" label="Interest rate" type={accountNumberType(interest)}
        value={interest} min={0} step="0.005" inputMode="decimal" placeholder="5.25" />
      <Select name="account[accountable_attributes][rate_type]" label="Rate type" options={loanRateTypes} placeholder="(none)"
        selected={accountFieldText(draft.rate_type ?? details.rate_type)} />
    </div>
    <Field name="account[accountable_attributes][term_months]" label="Term (months)" type={accountNumberType(term)}
      value={term} inputMode="numeric" placeholder="360" />
  </ManualAccountForm>
}
