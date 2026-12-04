import { TurboFrame } from '../../components/DS/buttonish'
import type { chartSeries } from '../pages/dashboard'

export function Sparkline({id,chartId,series,group=false}: {
  id:string; chartId:string; series:ReturnType<typeof chartSeries>; group?:boolean
}) {
  return <TurboFrame id={id}><div class="flex items-center justify-end gap-1">
    <div class={group?'w-8 h-3':'w-8 h-5'}><div id={chartId} class="h-full w-full" data-controller="time-series-chart"
      data-time-series-chart-data-value={JSON.stringify(series)} data-time-series-chart-stroke-width-value="1"
      data-time-series-chart-use-labels-value="false" data-time-series-chart-use-tooltip-value="false" /></div>
    <p class="font-mono text-right text-xs font-medium text-primary" style={`color: ${series.trend.color}`}>{series.trend.percent_formatted}</p>
  </div></TurboFrame>
}
