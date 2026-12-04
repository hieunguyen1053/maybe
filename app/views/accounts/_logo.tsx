import { workerColorLabelStyle } from '../shared/color_contrast'

export function AccountLogo({name,color,size='md'}:{name:string;color:string;size?:'sm'|'md'}) {
  const tint = `color-mix(in oklab, ${color} 10%, transparent)`
  return <span class={`worker-color-label flex items-center justify-center shrink-0 rounded-full border font-medium uppercase text-xs ${size==='sm'?'w-6 h-6':'w-8 h-8'}`}
    style={`${workerColorLabelStyle(color)};background-color:${tint};border-color:${tint}`}>{Array.from(name)[0]}</span>
}
