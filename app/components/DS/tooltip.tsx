import type { Child } from 'hono/jsx'
import { Icon } from './buttonish'

export function Tooltip({ text, placement = 'top', offset = 10, crossAxis = 0, children }: {
  text?: string; placement?: string; offset?: number; crossAxis?: number; children?: Child
}) {
  return <span data-controller="DS--tooltip" data-DS--tooltip-placement-value={placement}
    data-DS--tooltip-offset-value={offset} data-DS--tooltip-cross-axis-value={crossAxis} class="inline-flex">
    {children ?? <Icon name="info" size="sm" />}
    <div role="tooltip" data-DS--tooltip-target="tooltip" class="absolute z-50 hidden rounded-md bg-gray-700 px-1.5 py-1 text-sm">
      <div class="fg-inverse max-w-[200px] font-normal">{text}</div>
    </div>
  </span>
}
