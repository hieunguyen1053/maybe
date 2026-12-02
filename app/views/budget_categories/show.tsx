import { Buttonish, Dialog } from '../../components/DS/buttonish'
import { formatMoney, Money } from '../../../lib/money'

export type BudgetRecentTransaction={id:string;date:string;name:string;amount:string;currency:string}

export function BudgetCategoryShow({
  title,color,month,currency,initialized,actual,budgeted,average,median,segments,recent,transactionsUrl,
}: {
  title:string;color:string;month:string;currency:string;initialized:boolean;actual:string;budgeted:string
  average:string;median:string;segments:{id:string;amount:string;color:string}[];recent:BudgetRecentTransaction[];transactionsUrl:string
}) {
  const actualAmount=new Money(actual)
  const available=new Money(budgeted).minus(actualAmount)
  const nameInitial=title.trim().slice(0,1).toUpperCase()||'U'
  return <Dialog title={title} variant="drawer">
    <div class="space-y-4">
      <header class="flex items-center justify-between gap-3 px-3 pt-2">
        <div>
          <p class="text-sm text-secondary">Category</p>
          <p class="text-sm text-secondary"><span class="text-primary">{formatMoney(actual,currency)}</span>
            {initialized&&<> / <span>{formatMoney(budgeted,currency)}</span></>}</p>
        </div>
        {initialized&&<div class="h-10 w-10 shrink-0" data-controller="donut-chart" data-donut-chart-segments-value={JSON.stringify(segments)}
          data-donut-chart-segment-height-value="5" data-donut-chart-segment-opacity-value="0.2">
          <div class="relative h-full w-full" data-donut-chart-target="contentContainer">
            <div class="absolute inset-0 pointer-events-none" data-donut-chart-target="chartContainer"></div>
            <div class="flex h-full w-full items-center justify-center rounded-full text-sm font-medium" style={`color:${color};background-color:color-mix(in srgb,${color} 8%,transparent)`}
              data-donut-chart-target="defaultContent">{nameInitial}</div>
          </div>
        </div>}
      </header>
      <section class="rounded-xl bg-container-inset p-4">
        <dl class="space-y-3">
          <div class="flex items-center justify-between text-sm"><dt class="text-secondary">{month} spending</dt><dd class="font-medium">{formatMoney(actual,currency)}</dd></div>
          {initialized&&<>
            <div class="flex items-center justify-between text-sm"><dt class="text-secondary">Status</dt>
              <dd class={`font-medium ${available.isNegative()?'text-red-500':available.isZero()?'text-orange-500':'text-green-600'}`}>
                {available.isNegative()?`${formatMoney(available.abs(),currency)} overspent`:`${formatMoney(available,currency)} left`}
              </dd>
            </div>
            <div class="flex items-center justify-between text-sm"><dt class="text-secondary">Budgeted</dt><dd class="font-medium">{formatMoney(budgeted,currency)}</dd></div>
          </>}
          <div class="flex items-center justify-between text-sm"><dt class="text-secondary">Monthly average spending</dt><dd class="font-medium">{formatMoney(average,currency)}</dd></div>
          <div class="flex items-center justify-between text-sm"><dt class="text-secondary">Monthly median spending</dt><dd class="font-medium">{formatMoney(median,currency)}</dd></div>
        </dl>
      </section>
      <section class="space-y-3">
        <h3 class="px-3 text-sm font-medium">Recent Transactions</h3>
        <div class="space-y-2 px-3 py-2">
          {recent.length ? <ul class="mb-4 space-y-3">{recent.map((entry,index)=><li class="flex gap-4 text-sm">
            <div class="flex flex-col items-center gap-1.5 pt-2"><div class="h-1.5 w-1.5 rounded-full bg-gray-300"></div>
              {index<recent.length-1&&<div class="h-12 w-px bg-alpha-black-200"></div>}</div>
            <div class="flex w-full justify-between gap-3"><div><p class="text-xs uppercase text-secondary">
              {new Intl.DateTimeFormat('en',{month:'short',day:'2-digit',timeZone:'UTC'}).format(new Date(entry.date+'T00:00:00Z'))}</p>
              <a href={`/transactions/${entry.id}`} class="text-primary hover:underline" data-turbo-frame="_top">{entry.name}</a></div>
              <p class="font-medium">{formatMoney(entry.amount,entry.currency)}</p></div>
          </li>)}</ul> : <p class="text-sm text-secondary">No transactions found for this budget period.</p>}
          {recent.length>0 && <Buttonish href={transactionsUrl} frame="_top" variant="outline" classes="w-full justify-center">View all category transactions</Buttonish>}
        </div>
      </section>
    </div>
  </Dialog>
}
