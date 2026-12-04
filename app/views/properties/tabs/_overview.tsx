import { formatMoney } from '../../../../lib/money'
import { Buttonish } from '../../../components/DS/buttonish'
import type { Entry } from '../../../models/ledger'
import { formatMeasurement } from '../../../models/measurement'
import { defaultAreaUnit } from '../../../models/property'
import type { AccountBalance } from '../../../services/finance_compute'
import { AccountSummaryCard, AccountValuationTrend } from '../../accounts/_summary_card'

export function PropertyOverview({account,valuation,locale}: {account:AccountBalance;valuation:Pick<Entry,'amount'|'currency'>|null;locale?:string}) {
  const details = JSON.parse(account.details ?? '{}') as Record<string,string|number|null>
  const purchasePrice = valuation?.amount ?? account.balance
  return <>
    <div class="grid grid-cols-3 gap-2">
      <AccountSummaryCard title="Market Value">{formatMoney(account.balance,account.currency,{locale})}</AccountSummaryCard>
      <AccountSummaryCard title="Purchase Price">{formatMoney(purchasePrice,valuation?.currency ?? account.currency,{locale})}</AccountSummaryCard>
      <AccountSummaryCard title="Trend"><AccountValuationTrend balance={account.balance} previous={purchasePrice} currency={account.currency} locale={locale} /></AccountSummaryCard>
      <AccountSummaryCard title="Year Built">{details.year_built ?? 'Unknown'}</AccountSummaryCard>
      <AccountSummaryCard title="Living Area">{formatMeasurement(details.area_value,details.area_unit ?? defaultAreaUnit) ?? 'Unknown'}</AccountSummaryCard>
    </div>
    <div class="flex justify-center py-8"><Buttonish href={`/properties/${account.id}/edit`} variant="ghost" frame="modal">Edit account details</Buttonish></div>
  </>
}
