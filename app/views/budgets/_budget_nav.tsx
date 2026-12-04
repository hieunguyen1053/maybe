import { Icon } from '../../components/DS/buttonish'
import { budgetParam, type Budget } from '../../models/budget'

export function budgetWizardNavigation(budget:Budget,step:'setup'|'categories',allocated:boolean) {
  const path = '/budgets/'+budgetParam(budget.month)
  const steps = [
    {key:'setup',name:'Setup',href:path+'/edit',complete:Boolean(budget.initialized)},
    {key:'categories',name:'Categories',href:path+'/budget_categories',complete:allocated},
  ]
  return {
    previous:step==='setup'?path:path+'/edit', cancel:path,
    navigation:<nav aria-label="Budget setup"><ul class="flex items-center gap-2">
      {steps.map(({key,name,href,complete},index)=>{
        const current = key===step
        const color = current?'text-primary':complete?'text-green-600 theme-dark:text-green-400':'text-secondary'
        const background = current?'bg-primary text-primary':complete?'bg-green-600/10 border-alpha-black-25':'bg-container-inset'
        return <li class="flex items-center gap-2 group">
          <a href={href} aria-current={current?'step':undefined} class="flex items-center gap-3">
            <span class={`flex items-center gap-2 text-sm font-medium ${color}`}><span
              class={`${background} w-7 h-7 rounded-full shrink-0 inline-flex items-center justify-center border border-transparent`}
              aria-hidden="true">{complete&&!current?<Icon name="check" size="sm" />:index+1}</span>{name}</span>
          </a>
          <hr class="border border-secondary w-6 sm:w-12 group-last:hidden" />
        </li>
      })}
    </ul></nav>,
  }
}
