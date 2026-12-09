import { Icon, safeIconName } from '../../components/DS/buttonish'
import type { budgetCategorySegments } from '../../models/budget_category'
import { workerColorLabelStyle } from '../shared/color_contrast'

export function BudgetCategoryDonut({name,color,icon,segments}:{
  name:string;color:string;icon?:string;segments:ReturnType<typeof budgetCategorySegments>
}) {
  const translucentColor = /^#[\da-f]{6}$/i.test(color)
    ? `${color}${Math.round(0.05*255).toString(16).padStart(2,'0')}`
    : `color-mix(in srgb,${color} 5%,transparent)`
  return <div class="relative h-full" data-controller="donut-chart"
    data-donut-chart-segments-value={JSON.stringify(segments)} data-donut-chart-segment-height-value="5"
    data-donut-chart-segment-opacity-value="0.2">
    <div class="absolute inset-0 pointer-events-none" data-donut-chart-target="chartContainer"></div>
    <div class="flex justify-center items-center h-full p-1" data-donut-chart-target="contentContainer">
      <div class="worker-color-label h-full w-full rounded-full flex flex-col items-center justify-center"
        style={`${workerColorLabelStyle(color)};background-color:${translucentColor}`} data-donut-chart-target="defaultContent">
        {icon ? <Icon name={safeIconName(icon)} size="sm" color="current" /> : <span class="text-sm uppercase">{Array.from(name)[0]}</span>}
      </div>
    </div>
  </div>
}
