import type { Account } from '../ledger'
import type { IconName } from '../../components/DS/buttonish'

export const accountableTypeNames = {
  depository:'Depository', investment:'Investment', crypto:'Crypto', property:'Property', vehicle:'Vehicle',
  other_asset:'OtherAsset', credit_card:'CreditCard', loan:'Loan', other_liability:'OtherLiability',
} as const satisfies Record<Account['type'],string>

export type AccountableName = (typeof accountableTypeNames)[Account['type']]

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
