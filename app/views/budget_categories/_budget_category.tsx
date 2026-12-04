import { Icon, safeIconName, TurboFrame } from '../../components/DS/buttonish'
import { formatMoney, Money } from '../../../lib/money'
import { budgetCategorySegments } from '../../models/budget_category'
import { BudgetCategoryDonut } from './_budget_category_donut'
import { workerColorLabelStyle } from '../shared/color_contrast'

export function BudgetCategoryRow({id,path,name,color,icon,actual,planned,currency,initialized,median,locale='en'}: {
  id:string;path:string;name:string;color:string;icon?:string;actual:InstanceType<typeof Money>;planned:InstanceType<typeof Money>
  currency:string;initialized:boolean;median:string;locale?:string
}) {
  const available = planned.minus(actual)
  const over = available.isNegative()
  const statusColor = over?'text-red-500 theme-dark:text-red-400':available.isZero() && planned.gt(0)?'text-orange-500':'text-secondary'
  const segments = budgetCategorySegments(id,color,actual,available)
  return <TurboFrame id={`budget_category_${id}`} classes="w-full">
    <a href={`${path}/budget_categories/${id}`} data-turbo-frame="drawer" class="group w-full p-4 flex items-center gap-3 bg-container">
      {initialized ? <div class="shrink-0 h-10 w-10 group-hover:scale-105 transition-all duration-300">
        <BudgetCategoryDonut name={name} color={color} icon={icon} segments={segments} />
      </div> : <div class="worker-color-label w-8 h-8 group-hover:scale-105 transition-all duration-300 rounded-full flex justify-center items-center" style={workerColorLabelStyle(color)}>
        {icon ? <Icon name={safeIconName(icon)} color="current" /> : <span class="worker-color-label flex justify-center items-center shrink-0 w-6 h-6 rounded-full border text-center font-medium uppercase text-xs"
          style={`${workerColorLabelStyle(color)};background-color:color-mix(in oklab,${color} 10%,transparent);border-color:color-mix(in oklab,${color} 10%,transparent)`}>
          {Array.from(name)[0]?.toUpperCase()}
        </span>}
      </div>}
      <div>
        <p class="text-sm font-medium text-primary">{name}</p>
        {initialized ? <p class={`text-sm font-medium ${statusColor}`}>{formatMoney(available.abs(),currency,{locale})} {over?'over':'left'}</p>
          : <p class="text-sm font-medium text-secondary">{formatMoney(median,currency,{locale})} avg</p>}
      </div>
      <div class="ml-auto text-right">
        <p class="text-sm font-medium text-primary">{formatMoney(actual,currency,{locale})}</p>
        {initialized && <p class="text-sm text-secondary">from {formatMoney(planned,currency,{locale})}</p>}
      </div>
    </a>
  </TurboFrame>
}
