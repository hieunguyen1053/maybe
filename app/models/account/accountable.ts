import type { Account } from '../ledger'
import type { IconName } from '../../components/DS/buttonish'

export const accountables: { type: Account['type']; path: string; group: string; singular: string; color: string; icon: IconName; classification: Account['classification'] }[] = [
  { type: 'depository', path: 'depositories', group: 'Cash', singular: 'Cash', color: '#875BF7', icon:'landmark', classification: 'asset' },
  { type: 'investment', path: 'investments', group: 'Investments', singular: 'Investment', color: '#1570EF', icon:'chart-line', classification: 'asset' },
  { type: 'crypto', path: 'cryptos', group: 'Crypto', singular: 'Crypto', color: '#737373', icon:'bitcoin', classification: 'asset' },
  { type: 'property', path: 'properties', group: 'Properties', singular: 'Property', color: '#06AED4', icon:'house', classification: 'asset' },
  { type: 'vehicle', path: 'vehicles', group: 'Vehicles', singular: 'Vehicle', color: '#F23E94', icon:'car-front', classification: 'asset' },
  { type: 'other_asset', path: 'other_assets', group: 'Other Assets', singular: 'Other Asset', color: '#12B76A', icon:'plus', classification: 'asset' },
  { type: 'credit_card', path: 'credit_cards', group: 'Credit Cards', singular: 'Credit Card', color: '#F13636', icon:'credit-card', classification: 'liability' },
  { type: 'loan', path: 'loans', group: 'Loans', singular: 'Loan', color: '#D444F1', icon:'hand-coins', classification: 'liability' },
  { type: 'other_liability', path: 'other_liabilities', group: 'Other Liabilities', singular: 'Other Liability', color: '#737373', icon:'minus', classification: 'liability' },
]

type DetailField = { key: string; label: string; type?: string; options?: [string, string][]; address?: boolean }
export const accountDetailFields: Partial<Record<Account['type'], DetailField[]>> = {
  vehicle: [
    { key: 'make', label: 'Make' }, { key: 'model', label: 'Model' }, { key: 'year', label: 'Year', type: 'number' },
    { key: 'mileage_value', label: 'Mileage', type: 'number' }, { key: 'mileage_unit', label: 'Mileage unit', options: [['mi', 'Miles'], ['km', 'Kilometers']] },
  ],
  loan: [
    { key: 'initial_balance', label: 'Original balance', type: 'number' }, { key: 'interest_rate', label: 'Interest rate', type: 'number' },
    { key: 'rate_type', label: 'Rate type', options: [['fixed', 'Fixed'], ['variable', 'Variable'], ['adjustable', 'Adjustable']] },
    { key: 'term_months', label: 'Term (months)', type: 'number' },
  ],
  credit_card: [
    { key: 'available_credit', label: 'Available credit', type: 'number' }, { key: 'minimum_payment', label: 'Minimum payment', type: 'number' },
    { key: 'apr', label: 'APR', type: 'number' }, { key: 'expiration_date', label: 'Expiration date', type: 'date' },
    { key: 'annual_fee', label: 'Annual fee', type: 'number' },
  ],
  property: [
    { key: 'year_built', label: 'Year built', type: 'number' }, { key: 'area_value', label: 'Area', type: 'number' },
    { key: 'area_unit', label: 'Area unit', options: [['sqft', 'Square feet'], ['sqm', 'Square meters']] },
    { key: 'line1', label: 'Address', address: true }, { key: 'locality', label: 'City', address: true },
    { key: 'region', label: 'State or province', address: true }, { key: 'postal_code', label: 'Postal code', address: true },
    { key: 'country', label: 'Country', address: true },
  ],
}

export function accountDetailName(field: DetailField) {
  return 'account[accountable_attributes]' + (field.address ? '[address_attributes]' : '') + '[' + field.key + ']'
}
