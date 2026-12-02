import { Buttonish, Dialog } from '../../components/DS/buttonish'
import type { Account } from '../../models/ledger'
import { Field, MoneyField, Select } from '../layouts/application'

const subtypes = [
  { value: 'single_family_home', label: 'Single Family Home' },
  { value: 'multi_family_home', label: 'Multi-Family Home' },
  { value: 'condominium', label: 'Condominium' },
  { value: 'townhouse', label: 'Townhouse' },
  { value: 'investment_property', label: 'Investment Property' },
  { value: 'second_home', label: 'Second Home' },
]

function Tabs({ account, active }: { account?: Account; active: 'overview' | 'value' | 'address' }) {
  return <nav class="flex w-36 shrink-0 flex-col gap-1" aria-label="Property setup">
    {([
      ['overview', 'Overview', account ? `/properties/${account.id}/edit` : undefined],
      ['value', 'Value', account ? `/properties/${account.id}/balances` : undefined],
      ['address', 'Address', account ? `/properties/${account.id}/address` : undefined],
    ] as const).map(([key, label, href]) => href && key !== active
      ? <a class="rounded-lg px-3 py-2 text-sm text-secondary hover:bg-gray-100" href={href} data-turbo-frame="modal">{label}</a>
      : <span class="rounded-lg bg-gray-100 px-3 py-2 text-sm font-medium" aria-current={key === active ? 'step' : undefined}>{label}</span>)}
  </nav>
}

export function PropertyOverviewForm({ account, returnTo }: { account?: Account; returnTo?: string }) {
  const details = account ? JSON.parse(account.details ?? '{}') as Record<string, string> : {}
  return <Dialog title="Enter property manually">
    <div class="flex gap-4">
      <Tabs account={account} active="overview" />
      <form method="post" action={account ? `/properties/${account.id}` : '/properties'} class="grid min-w-0 flex-1 content-start gap-3">
        {account && <input type="hidden" name="_method" value="patch" />}
        <input type="hidden" name="account[accountable_type]" value="Property" />
        {!account && <input type="hidden" name="account[return_to]" value={returnTo ?? ''} />}
        <Field name="account[name]" label="Name" value={account?.name} placeholder="My property" required />
        <Select name="account[subtype]" label="Property type" selected={account?.subtype ?? ''} placeholder="Select type" options={subtypes} required />
        <Field name="account[accountable_attributes][year_built]" label="Year built (optional)" type="number"
          value={details.year_built} min={1800} max={new Date().getFullYear()} />
        <div class="grid grid-cols-2 gap-2">
          <Field name="account[accountable_attributes][area_value]" label="Area (optional)" type="number" value={details.area_value} min={0} />
          <Select name="account[accountable_attributes][area_unit]" label="Area unit" selected={details.area_unit ?? 'sqft'}
            options={[{ value: 'sqft', label: 'Square feet' }, { value: 'sqm', label: 'Square meters' }]} />
        </div>
        <div class="flex justify-end"><button class="button">{account?.status === 'active' ? 'Save' : 'Next'}</button></div>
      </form>
    </div>
  </Dialog>
}

export function PropertyBalanceForm({ account, balance, notice }: { account: Account; balance?: string; notice?: string }) {
  return <Dialog title="Enter property manually">
    <div class="flex gap-4">
      <Tabs account={account} active="value" />
      <form method="post" action={`/properties/${account.id}/update_balances`} class="grid min-w-0 flex-1 content-start gap-3">
        <input type="hidden" name="_method" value="patch" />
        {notice && <p role="status" class="text-sm text-green-700">{notice}</p>}
        <MoneyField name="account[balance]" currencyName="account[currency]" label="Estimated market value"
          value={balance??'0'} currency={account.currency} required />
        <p class="text-xs text-secondary">An estimate of the property’s current market value.</p>
        <div class="flex justify-end"><Buttonish type="submit">{account.status === 'active' ? 'Save' : 'Next'}</Buttonish></div>
      </form>
    </div>
  </Dialog>
}

export function PropertyAddressForm({ account, notice }: { account: Account; notice?: string }) {
  const details = JSON.parse(account.details ?? '{}') as Record<string, string>
  return <Dialog title="Enter property manually">
    <div class="flex gap-4">
      <Tabs account={account} active="address" />
      <form method="post" action={`/properties/${account.id}/update_address`} class="grid min-w-0 flex-1 content-start gap-3">
        <input type="hidden" name="_method" value="patch" />
        {notice && <p role="status" class="text-sm text-green-700">{notice}</p>}
        <Field name="property[address_attributes][line1]" label="Address line 1" value={details.line1} placeholder="123 Main Street" />
        <div class="grid grid-cols-2 gap-2">
          <Field name="property[address_attributes][locality]" label="City" value={details.locality} />
          <Field name="property[address_attributes][region]" label="State/Region" value={details.region} />
        </div>
        <div class="grid grid-cols-2 gap-2">
          <Field name="property[address_attributes][postal_code]" label="Postal code" value={details.postal_code} />
          <Field name="property[address_attributes][country]" label="Country" value={details.country} />
        </div>
        <div class="flex justify-end"><Buttonish type="submit">Save</Buttonish></div>
      </form>
    </div>
  </Dialog>
}
