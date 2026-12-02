import { formatMoney } from '../../../../lib/money'
import { Buttonish } from '../../../components/DS/buttonish'
import type { Entry } from '../../../models/ledger'
import { vehicleMileage } from '../../../models/vehicle'
import type { AccountBalance } from '../../../services/finance_compute'
import { AccountSummaryCard, AccountValuationTrend } from '../../accounts/_summary_card'

export function VehicleOverview({ account, valuation }: { account:AccountBalance; valuation:Pick<Entry,'amount'|'currency'>|null }) {
  const details = JSON.parse(account.details ?? '{}') as Record<string,unknown>
  const purchasePrice = valuation?.amount ?? account.balance
  const makeAndModel = [details.make,details.model].filter((value)=>typeof value==='string' && value.trim()).join(' ')
  const year = typeof details.year==='number' || (typeof details.year==='string' && details.year) ? details.year : 'Unknown'
  return <>
    <div class="grid grid-cols-3 gap-2">
      <AccountSummaryCard title="Make & Model">{makeAndModel || 'Unknown'}</AccountSummaryCard>
      <AccountSummaryCard title="Year">{year}</AccountSummaryCard>
      <AccountSummaryCard title="Mileage">{vehicleMileage(details) ?? 'Unknown'}</AccountSummaryCard>
      <AccountSummaryCard title="Purchase Price">{formatMoney(purchasePrice,valuation?.currency ?? account.currency)}</AccountSummaryCard>
      <AccountSummaryCard title="Current Price">{formatMoney(account.balance,account.currency)}</AccountSummaryCard>
      <AccountSummaryCard title="Trend"><AccountValuationTrend balance={account.balance} previous={purchasePrice} currency={account.currency} /></AccountSummaryCard>
    </div>
    <div class="flex justify-center py-8"><Buttonish href={`/vehicles/${account.id}/edit`} variant="ghost" frame="modal">Edit account details</Buttonish></div>
  </>
}
