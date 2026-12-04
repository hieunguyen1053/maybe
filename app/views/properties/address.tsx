import type { Account } from '../../models/ledger'
import { propertyAddressFields } from '../../models/property'
import { accountFieldText } from '../accounts/_manual_form'
import { Field } from '../layouts/application'
import { PropertyForm } from './_form'

export function PropertyAddressForm({account,draft={},error,notice}: {
  account:Account; draft?:Record<string,unknown>; error?:string; notice?:string
}) {
  const details = JSON.parse(account.details ?? '{}') as Record<string,unknown>
  const persisted = details.address_set===true || propertyAddressFields.some((field)=>Object.hasOwn(details,field))
  const value = (field:string) => accountFieldText(draft[field] ?? details[field])
  return <PropertyForm account={account} active="address" action={`/properties/${account.id}/update_address`}
    frame={account.status==='draft'&&!persisted?'_top':undefined} error={error} notice={notice}>
    <Field name="property[address_attributes][line1]" label="Address Line 1" value={value('line1')} placeholder="123 Main Street" />
    <div class="flex items-center gap-2">
      <Field name="property[address_attributes][locality]" label="City" value={value('locality')} placeholder="San Francisco" />
      <Field name="property[address_attributes][region]" label="State/Region" value={value('region')} placeholder="CA" />
    </div>
    <div class="flex items-center gap-2">
      <Field name="property[address_attributes][postal_code]" label="Postal Code" value={value('postal_code')} placeholder="12345" />
      <Field name="property[address_attributes][country]" label="Country" value={value('country')} placeholder="USA" />
    </div>
  </PropertyForm>
}
