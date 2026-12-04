import type { Account } from '../../models/ledger'
import { defaultAreaUnit, propertyAreaUnits, propertySubtypes } from '../../models/property'
import { accountFieldText, accountNumberType } from '../accounts/_manual_form'
import { Field, Select } from '../layouts/application'
import { PropertyForm } from './_form'

export function PropertyDetailsForm({account,year,draft={},error,notice}: {
  account?:Account; year:number; draft?:Record<string,unknown>; error?:string; notice?:string
}) {
  const details = JSON.parse(account?.details ?? '{}') as Record<string,unknown>
  const yearBuilt = accountFieldText(draft.year_built ?? details.year_built)
  const area = accountFieldText(draft.area_value ?? details.area_value)
  const subtype = accountFieldText(draft.subtype ?? account?.subtype)
  const selectedSubtype = subtype && propertySubtypes.some((option)=>option.value===subtype) ? subtype : undefined
  return <PropertyForm account={account} active="overview" action={account?`/properties/${account.id}`:'/properties'} error={error} notice={notice}>
    <input type="hidden" name="account[accountable_type]" value="Property" />
    {account && <input type="hidden" name="account[accountable_attributes][id]" value={account.accountable_id} />}
    <Field name="account[name]" label="Name" value={accountFieldText(draft.name ?? account?.name)} placeholder="Vacation home" required />
    <Select name="account[subtype]" label="Property type" selected={selectedSubtype} placeholder="Select type" options={propertySubtypes} required />
    <div class="flex items-center gap-2">
      <Field name="account[accountable_attributes][year_built]" label="Year Built (optional)" type={accountNumberType(yearBuilt)}
        value={yearBuilt} min={1800} max={year} placeholder="1990" />
    </div>
    <div class="flex items-center gap-2">
      <Field name="account[accountable_attributes][area_value]" label="Area (optional)" type={accountNumberType(area)}
        value={area} min={0} placeholder="1200" />
      <Select name="account[accountable_attributes][area_unit]" label="Area Unit" options={propertyAreaUnits}
        selected={accountFieldText(draft.area_unit ?? details.area_unit) || defaultAreaUnit} />
    </div>
  </PropertyForm>
}
