import type { Account } from '../../models/ledger'
import { accountNumberType } from '../accounts/_manual_form'
import { Field, MoneyField } from '../layouts/application'
import { PropertyForm } from './_form'

export function PropertyBalanceForm({account,balance,error,notice}: {
  account:Account; balance:string; error?:string; notice?:string
}) {
  const label = 'Estimated market value'
  return <PropertyForm account={account} active="value" action={`/properties/${account.id}/update_balances`} error={error} notice={notice}>
    {accountNumberType(balance)==='text' ? <Field name="account[balance]" label={label} value={balance} inputMode="decimal" />
      : <MoneyField name="account[balance]" currencyName="account[currency]" label={label} value={balance} currency={account.currency}
        labelTooltip="The estimated market value of your property. This number can often be found on sites like Zillow or Redfin, and is never an exact number." />}
  </PropertyForm>
}
