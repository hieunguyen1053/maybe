import { formatMoney, Money } from '../../../lib/money'
import { budgetCategorySpending } from '../../models/budget_category'
import type { Category } from '../../models/ledger'
import type { Dashboard } from '../../services/finance_compute'

export function BudgetActualsSummary({report,categories,currency}:{report:Dashboard;categories:Category[];currency:string}) {
  const roots = categories.filter(({parent_id})=>!parent_id)
  const sections = [['Income',report.income,report.earned],['Expenses',report.expenses,report.spent]] as const
  return <div class="bg-container rounded-xl shadow-border-xs">
    {sections.map(([title,total,amounts])=>{
      const sum = new Money(total)
      const groups = [...roots.map((category)=>({name:category.name,color:category.color,amount:budgetCategorySpending(category,categories,amounts)})),
        {name:'Uncategorized',color:'#737373',amount:budgetCategorySpending(undefined,categories,amounts)}]
        .filter(({amount})=>!amount.isZero()).sort((a,b)=>b.amount.cmp(a.amount))
        .map((group)=>({...group,weight:sum.isZero()?new Money(0):group.amount.div(sum).times(100)}))
      return <section class="p-4 border-b border-secondary last:border-b-0">
        <h3 class="text-sm text-secondary mb-2">{title}</h3>
        <p class="mb-2 text-xl font-medium text-primary">{formatMoney(total,currency)}</p>
        {groups.length>0 && <>
          <div class="flex h-1.5 mb-3 gap-1" aria-hidden="true">{groups.map(({color,weight})=>
            <div class="h-full rounded-full" style={`background-color:${color};width:${weight.toFixed(4)}%`} />)}</div>
          <ul class="flex flex-wrap gap-x-2.5 gap-y-1 text-xs">
            {groups.map(({name,color,weight})=><li class="flex items-center gap-1.5">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" style={`background-color:${color}`} aria-hidden="true" />
              <span class="text-secondary">{name}</span><span class="text-primary">{weight.toFixed(0)}%</span>
            </li>)}
          </ul>
        </>}
      </section>
    })}
  </div>
}
