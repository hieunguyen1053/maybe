import { defaultMileageUnit, vehicleMileageUnits } from '../../models/vehicle'
import { accountFieldText, accountNumberType, ManualAccountForm, type AccountEditor } from '../accounts/_manual_form'
import { Field, Select } from '../layouts/application'

export function VehicleForm({ maxYear, ...props }: AccountEditor & { maxYear:number }) {
  const { account, draft = {} } = props
  const details = JSON.parse(account?.details ?? '{}') as Record<string,unknown>
  const year = accountFieldText(draft.year ?? details.year)
  const mileage = accountFieldText(draft.mileage_value ?? details.mileage_value)
  return <ManualAccountForm {...props} accountableType="Vehicle">
    <hr class="border-divider my-4" />
    <div class="space-y-2">
      <div class="flex items-center gap-2">
        <Field name="account[accountable_attributes][make]" label="Make" placeholder="Toyota" value={accountFieldText(draft.make ?? details.make)} />
        <Field name="account[accountable_attributes][model]" label="Model" placeholder="Camry" value={accountFieldText(draft.model ?? details.model)} />
      </div>
      <div class="flex items-center gap-2">
        <Field name="account[accountable_attributes][year]" label="Year" type={accountNumberType(year)} inputMode="numeric"
          value={year} min={1900} max={maxYear} placeholder="2023" />
        <Field name="account[accountable_attributes][mileage_value]" label="Mileage" type={accountNumberType(mileage)} inputMode="numeric"
          value={mileage} min={0} placeholder="15000" />
        <Select name="account[accountable_attributes][mileage_unit]" label="Unit" options={vehicleMileageUnits}
          selected={accountFieldText(draft.mileage_unit ?? details.mileage_unit) || defaultMileageUnit} />
      </div>
    </div>
  </ManualAccountForm>
}
