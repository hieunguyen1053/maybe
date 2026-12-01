import { raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import { Activity, ArrowRightLeft, Bitcoin, CarFront, ChartLine, CircleMinus, CirclePlus, House, Landmark, ArrowLeft, ArrowRight, ArrowUpDown, Box, Calendar, ChartPie, ChevronDown, ChevronLeft, ChevronRight, CreditCard, Trash2,
  Download, Ellipsis, GitBranch, HandCoins, HardDriveUpload, Layers, ListFilter, LogOut, Map, Megaphone, MessageCircleQuestion, Minus, PanelLeft, Plus,
  RefreshCw, Search, Settings, Shapes, Store, Tags, TriangleAlert, Wallet, X } from 'lucide-static'

const icons = {
  'arrow-right-left': ArrowRightLeft, 'minus-circle': CircleMinus, 'plus-circle': CirclePlus, bitcoin: Bitcoin, 'car-front': CarFront,
  'chart-line': ChartLine, house: House, landmark: Landmark, 'hand-coins': HandCoins, activity: Activity, 'arrow-left': ArrowLeft, 'arrow-right': ArrowRight, 'arrow-up-down': ArrowUpDown, box: Box,
  calendar: Calendar, 'pie-chart': ChartPie, 'chevron-down': ChevronDown, 'chevron-left': ChevronLeft, 'chevron-right': ChevronRight,
  'credit-card': CreditCard, download: Download, ellipsis: Ellipsis, 'git-branch': GitBranch, 'hard-drive-upload': HardDriveUpload,
  layers: Layers, 'list-filter': ListFilter, 'log-out': LogOut, map: Map, megaphone: Megaphone, 'message-circle-question': MessageCircleQuestion, 'panel-left': PanelLeft, plus: Plus,
  'refresh-cw': RefreshCw, search: Search, settings: Settings, shapes: Shapes, store: Store, tags: Tags, 'trash-2': Trash2, 'triangle-alert': TriangleAlert, wallet: Wallet, minus: Minus, x: X,
} as const

export type IconName = keyof typeof icons
type IconColor = 'default' | 'current' | 'white' | 'warning'

export function Icon({ name, size = 'md', color = 'default' }: { name: IconName; size?: 'sm' | 'md' | 'lg'; color?: IconColor }) {
  const sizeClass = { sm: 'w-4 h-4', md: 'w-5 h-5', lg: 'w-6 h-6' }[size]
  const colorClass = { default: 'fg-gray', current: 'text-current', white: 'fg-inverse', warning: 'text-warning' }[color]
  return raw(icons[name].replace('<svg', `<svg aria-hidden="true" class="shrink-0 ${sizeClass} ${colorClass}"`))
}

const variants = {
  primary: 'text-inverse bg-inverse hover:bg-inverse-hover disabled:bg-gray-500 theme-dark:disabled:bg-gray-400',
  secondary: 'text-primary bg-gray-50 theme-dark:bg-gray-700 hover:bg-gray-100 theme-dark:hover:bg-gray-600',
  outline: 'text-primary border border-secondary bg-transparent hover:bg-surface-hover',
  ghost: 'text-primary bg-transparent hover:bg-gray-100 theme-dark:hover:bg-gray-700',
  icon: 'hover:bg-gray-100 theme-dark:hover:bg-gray-700',
  icon_inverse: 'bg-inverse hover:bg-inverse-hover',
}

export function Buttonish({ href, icon, children, variant = 'primary', classes, frame, label, action, type = 'button', id }: {
  href?: string; icon?: IconName; children?: Child; variant?: keyof typeof variants; classes?: string; frame?: string
  label?: string; action?: string; type?: 'button' | 'submit'; id?: string
}) {
  const conflict = classes?.split(/\s+/).some((value) => ['hidden', 'flex'].includes(value))
  const iconOnly = variant === 'icon' || variant === 'icon_inverse'
  const className = ['font-medium whitespace-nowrap', !conflict && 'inline-flex items-center gap-1', !classes?.includes('rounded-full') && 'rounded-lg',
    iconOnly ? 'inline-flex items-center justify-center w-9 h-9' : 'px-3 py-2', 'text-sm', variants[variant], classes].filter(Boolean).join(' ')
  const body = <>{icon && <Icon name={icon} color={variant === 'primary' || variant === 'icon_inverse' ? 'white' : 'default'} />}{children}</>
  return href
    ? <a id={id} href={href} class={className} data-turbo-frame={frame} aria-label={label}>{body}</a>
    : <button id={id} type={type} class={className} data-action={action} data-turbo-frame={frame} aria-label={label}>{body}</button>
}

export function TurboFrame({ id, source, loading, children, classes }: {
  id: string; source?: string; loading?: 'lazy' | 'eager'; children?: Child; classes?: string
}) {
  return <turbo-frame id={id} src={source} loading={loading} class={classes}>{children}</turbo-frame>
}

export function Dialog({ title, children, variant = 'modal', subtitle }: {
  title: string; children?: Child; variant?: 'modal' | 'drawer'; subtitle?: string
}) {
  const drawer = variant === 'drawer'
  return <TurboFrame id={variant}><dialog class={`w-full h-full bg-transparent theme-dark:backdrop:bg-alpha-black-900 backdrop:bg-overlay ${drawer ? 'lg:p-3' : 'lg:p-1'}`}
    data-controller="DS--dialog hotkey" data-DS--dialog-auto-open-value="true" data-DS--dialog-reload-on-close-value="false"
    data-action="mousedown->DS--dialog#clickOutside keydown.esc->DS--dialog#close">
    <div class={`flex h-full w-full ${drawer ? 'items-end justify-end' : 'items-center justify-center'}`}>
      <div class={`flex flex-col bg-container rounded-xl shadow-border-xs mx-3 lg:mx-0 w-full overflow-hidden ${drawer ? 'lg:w-[550px] h-full' : 'max-h-full lg:max-w-[550px]'}`}
        data-DS--dialog-target="content">
        <div class="grow overflow-y-auto py-4 space-y-4 flex flex-col">
          <header class="px-4 flex flex-col gap-2">
            <div class="flex items-center justify-between gap-2">
              <h2 class={drawer ? 'font-medium text-primary text-lg' : 'font-medium text-primary'}>{title}</h2>
              <Buttonish icon="x" variant="icon" classes="ml-auto" action="DS--dialog#close" label="Close" />
            </div>
            {subtitle && <p class="text-sm text-secondary">{subtitle}</p>}
          </header>
          <div class="px-4 grow">{children}</div>
        </div>
      </div>
    </div>
  </dialog></TurboFrame>
}

export function FilledIcon({ icon }: { icon: IconName }) {
  return <div class="flex items-center justify-center shrink-0 rounded-lg bg-container-inset text-primary h-8 w-8">
    <Icon name={icon} color="current" />
  </div>
}
