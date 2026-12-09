import { Buttonish, Dialog, Icon } from '../../components/DS/buttonish'
import { formatMoney, Money } from '../../../lib/money'
import { BudgetCategoryDonut } from './_budget_category_donut'

export type BudgetRecentTransaction={id:string;date:string;name:string;amount:string;currency:string}

export function BudgetCategoryShow({
  title,color,icon,month,currency,initialized,actual,budgeted,average,median,segments,recent,transactionsUrl,locale='en',
}: {
  title:string;color:string;icon:string;month:string;currency:string;initialized:boolean;actual:string;budgeted:string
  average:string;median:string;segments:{id:string;amount:string;color:string}[];recent:BudgetRecentTransaction[];transactionsUrl:string;locale?:string
}) {
  const actualAmount=new Money(actual)
  const available=new Money(budgeted).minus(actualAmount)
  const status = available.isNegative() ? {icon:'circle-alert',color:'text-red-500 theme-dark:text-red-400',label:'overspent'} as const :
    available.isZero() ? {icon:'circle-x',color:'text-orange-500',label:'left'} as const :
    {icon:'circle-check',color:'text-green-500',label:'left'} as const
  const header = <div class="flex items-center gap-3 pr-10">
    <div>
      <p class="text-sm text-secondary">Category</p>
      <h3 class="text-2xl font-medium text-primary">{title}</h3>
      {initialized&&<p class="text-sm text-secondary"><span class="text-primary">{formatMoney(actual,currency,{locale})}</span>
        {' / '}<span>{formatMoney(budgeted,currency,{locale})}</span></p>}
    </div>
    {initialized&&<div class="ml-auto h-10 w-10 shrink-0">
      <BudgetCategoryDonut name={title} color={color} icon={icon} segments={segments} />
    </div>}
  </div>
  const summary = 'px-3 py-2 rounded-xl cursor-pointer bg-surface text-sm font-medium'
  return <Dialog title={title} header={header} variant="drawer">
    <div class="space-y-4">
      <details open><summary class={summary}>Overview</summary>
        <dl class="space-y-3 px-3 py-2 pb-4">
          <div class="flex items-center justify-between text-sm"><dt class="text-secondary">{month} spending</dt><dd class="font-medium">{formatMoney(actual,currency,{locale})}</dd></div>
          {initialized&&<>
            <div class="flex items-center justify-between text-sm"><dt class="text-secondary">Status</dt>
              <dd class={`flex items-center gap-1 font-medium ${status.color}`}>
                <Icon name={status.icon} size="sm" color="current" />
                {formatMoney(available.abs(),currency,{locale})} <span>{status.label}</span>
              </dd>
            </div>
            <div class="flex items-center justify-between text-sm"><dt class="text-secondary">Budgeted</dt><dd class="font-medium">{formatMoney(budgeted,currency,{locale})}</dd></div>
          </>}
          <div class="flex items-center justify-between text-sm"><dt class="text-secondary">Monthly average spending</dt><dd class="font-medium">{formatMoney(average,currency,{locale})}</dd></div>
          <div class="flex items-center justify-between text-sm"><dt class="text-secondary">Monthly median spending</dt><dd class="font-medium">{formatMoney(median,currency,{locale})}</dd></div>
        </dl>
      </details>
      <details open><summary class={summary}>Recent Transactions</summary>
        <div class="space-y-2 px-3 py-4">
          {recent.length ? <ul class="mb-4 space-y-3">{recent.map((entry,index)=><li class="flex gap-4 text-sm">
            <div class="flex flex-col items-center gap-1.5 pt-2"><div class="h-1.5 w-1.5 rounded-full bg-gray-300 theme-dark:bg-gray-600"></div>
              {index<recent.length-1&&<div class="h-12 w-px bg-alpha-black-200"></div>}</div>
            <div class="flex w-full justify-between gap-3"><div><p class="text-xs uppercase text-secondary">
              {new Intl.DateTimeFormat('en',{month:'short',day:'2-digit',timeZone:'UTC'}).format(new Date(entry.date+'T00:00:00Z'))}</p>
              <a href="/transactions" class="text-primary hover:underline" data-turbo-frame="_top">{entry.name}</a></div>
              <p class="font-medium">{formatMoney(entry.amount,entry.currency,{locale})}</p></div>
          </li>)}</ul> : <p class="text-sm text-secondary">No transactions found for this budget period.</p>}
          {recent.length>0 && <Buttonish href={transactionsUrl} frame="_top" variant="outline" classes="w-full justify-center">View all category transactions</Buttonish>}
        </div>
      </details>
    </div>
  </Dialog>
}
