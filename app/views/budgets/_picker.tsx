import { Buttonish, Icon, TurboFrame } from '../../components/DS/buttonish'
import { budgetParam } from '../../models/budget'

const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']

export function BudgetPicker({year,minMonth,currentMonth}:{year:number;minMonth:string;currentMonth:string}) {
  const previousYearLast = `${String(year-1).padStart(4,'0')}-12`
  const nextYearFirst = `${String(year+1).padStart(4,'0')}-01`
  return <TurboFrame id="budget_picker">
    <div class="p-3 space-y-4" id="budget-picker">
      <div class="flex items-center gap-2 justify-between">
        {previousYearLast>=minMonth&&previousYearLast<=currentMonth ? <Buttonish href={`/budgets/picker?year=${year-1}`} frame="budget_picker"
          icon="chevron-left" variant="icon" label="Previous year" />
          : <span class="p-2 flex items-center justify-center text-subdued rounded-md"><Icon name="chevron-left" color="current" /></span>}
        <span class="w-40 text-center px-3 py-2 border border-tertiary rounded-md">{year}</span>
        {nextYearFirst<=currentMonth ? <Buttonish href={`/budgets/picker?year=${year+1}`} frame="budget_picker"
          icon="chevron-right" variant="icon" label="Next year" />
          : <span class="p-2 flex items-center justify-center text-subdued rounded-md"><Icon name="chevron-right" color="current" /></span>}
      </div>
      <div class="grid grid-cols-3 gap-2 text-sm text-center font-medium">{monthNames.map((name,index)=>{
        const month = `${String(year).padStart(4,'0')}-${String(index+1).padStart(2,'0')}`
        return month>=minMonth && month<=currentMonth
          ? <Buttonish href={'/budgets/'+budgetParam(month)} frame="_top" variant="ghost" classes="w-full justify-center">{name}</Buttonish>
          : <span class="px-3 py-2 text-subdued rounded-md">{name}</span>
      })}</div>
    </div>
  </TurboFrame>
}
