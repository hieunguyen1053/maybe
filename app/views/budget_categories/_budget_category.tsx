import { Icon, safeIconName, TurboFrame } from '../../components/DS/buttonish'
import { formatMoney, Money } from '../../../lib/money'
import { budgetCategorySegments } from '../../models/budget_category'
import { BudgetCategoryDonut } from './_budget_category_donut'

export function BudgetCategoryRow({id,path,name,color,icon,actual,planned,currency,initialized,median}: {
  id:string;path:string;name:string;color:string;icon:string;actual:InstanceType<typeof Money>;planned:InstanceType<typeof Money>
  currency:string;initialized:boolean;median:string
}) {
  const available = planned.minus(actual)
  const over = available.isNegative()
  const statusColor = over?'text-red-500':available.isZero() && planned.gt(0)?'text-orange-500':'text-secondary'
  const segments = budgetCategorySegments(id,color,actual,available)
  return <TurboFrame id={`budget_category_${id}`} classes="w-full">
    <a href={`${path}/budget_categories/${id}`} data-turbo-frame="drawer" class="group w-full p-4 flex items-center gap-3 bg-container">
      {initialized ? <div class="shrink-0 h-10 w-10 group-hover:scale-105 transition-all duration-300">
        <BudgetCategoryDonut name={name} color={color} icon={icon} segments={segments} />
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
