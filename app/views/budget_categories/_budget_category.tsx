import { Icon, safeIconName, TurboFrame } from '../../components/DS/buttonish'
import { formatMoney, Money } from '../../../lib/money'
import { budgetCategorySegments } from '../../models/budget_category'

export function BudgetCategoryRow({id,path,name,color,icon,actual,planned,currency,initialized,median}: {
  id:string;path:string;name:string;color:string;icon:string;actual:InstanceType<typeof Money>;planned:InstanceType<typeof Money>
  currency:string;initialized:boolean;median:string
}) {
  const available = planned.minus(actual)
  const over = available.isNegative()
  const statusColor = over?'text-red-500':available.isZero() && planned.gt(0)?'text-orange-500':'text-secondary'
  const segments = budgetCategorySegments(id,color,actual,available)
  return <TurboFrame id={`budget_category_${id}`}>
    <a href={`${path}/budget_categories/${id}`} data-turbo-frame="drawer" class="group w-full p-4 flex items-center gap-3 bg-container">
      {initialized ? <div class="relative shrink-0 h-10 w-10 group-hover:scale-105 transition-all" data-controller="donut-chart"
        data-donut-chart-segments-value={JSON.stringify(segments)} data-donut-chart-segment-height-value="5" data-donut-chart-segment-opacity-value="0.2">
        <div class="absolute inset-0 pointer-events-none" data-donut-chart-target="chartContainer"></div>
        <div class="flex h-full items-center justify-center p-1" data-donut-chart-target="contentContainer">
          <div class="flex h-full w-full items-center justify-center rounded-full" style={`color:${color};background:color-mix(in srgb,${color} 5%,transparent)`}
            data-donut-chart-target="defaultContent"><Icon name={safeIconName(icon)} size="sm" color="current" /></div>
        </div>
      </div> : <div class="flex h-8 w-8 shrink-0 items-center justify-center" style={`color:${color}`}>
        <Icon name={safeIconName(icon)} color="current" /></div>}
      <div class="min-w-0">
        <p class="text-sm font-medium text-primary">{name}</p>
        {initialized ? <p class={`text-sm font-medium ${statusColor}`}>{formatMoney(available.abs(),currency)} {over?'over':'left'}</p>
          : <p class="text-sm font-medium text-secondary">{formatMoney(median,currency)} avg</p>}
      </div>
      <div class="ml-auto text-right">
        <p class="text-sm font-medium text-primary">{formatMoney(actual,currency)}</p>
        {initialized && <p class="text-sm text-secondary">from {formatMoney(planned,currency)}</p>}
      </div>
    </a>
  </TurboFrame>
}
