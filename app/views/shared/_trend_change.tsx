import { Icon } from '../../components/DS/buttonish'

type Trend = {
  color: string
  icon: 'minus' | 'arrow-up' | 'arrow-down'
  value: { formatted: string }
  percent_formatted: string
}

export function TrendChange({ trend, comparison }: { trend: Trend; comparison?: string }) {
  return <p class="text-sm" style={`color:${trend.color}`}>
    {trend.icon === 'minus' ? 'no change' : <>
      <span class="font-mono">{trend.value.formatted}</span>
      {trend.percent_formatted.endsWith('%') && <span class="ml-1 font-mono">(<span class="inline-flex align-middle"><Icon name={trend.icon} size="sm" color="current" /></span>{trend.percent_formatted})</span>}
    </>}{comparison && <> <span class="text-secondary">{comparison}</span></>}
  </p>
}
