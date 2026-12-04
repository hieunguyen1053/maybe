import { raw } from 'hono/html'
import type { Child } from 'hono/jsx'
import { Activity, Asterisk, ArrowRightLeft, Bitcoin, CarFront, ChartLine, CircleMinus, CirclePlus, House, Landmark, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpDown, Box, Calendar, ChartPie, ChevronDown, ChevronLeft, ChevronRight, CreditCard, Trash2,
  Ambulance, Apple, Award, Baby, Battery, BedSingle, Beer, Bluetooth, Book, Briefcase, Building, Bus, Camera, CircleDollarSign, CookingPot, Cookie, CornerDownRight,
  Download, Dices, Dog, Drama, Drill, Drum, Dumbbell, Ellipsis, Gamepad2, GitBranch, GraduationCap, HandCoins, HandHelping, HardDriveUpload, Heart, IceCreamCone,
  Hash, Info, Layers, Lightbulb, ListFilter, LogOut, Map, Megaphone, MessageCircleQuestion, MessageSquareMore, Minus, Palette, PanelLeft, Phone, PiggyBank, Pill, Pizza, Plane, Plus, Printer, Puzzle, Ribbon,
  Pencil, RefreshCw, Search, Settings, Shapes, Store, Tags, TriangleAlert, Wallet, X, CopyPlus } from 'lucide-static'
import { Banknote, Bolt, ChartArea, Check, CircleAlert, CircleCheck, CircleDashed, CircleUser, CircleX, Copy, CornerDownLeft, Database, FolderPen, Frown, ImagePlus, Key, Keyboard,
  Link2, PencilLine, Settings2, ShieldCheck, ShieldPlus, Sparkles, Tag, Ticket, Trees, Users } from 'lucide-static'

const icons = {
  asterisk:Asterisk, 'arrow-right-left': ArrowRightLeft, 'minus-circle': CircleMinus, 'plus-circle': CirclePlus, bitcoin: Bitcoin, 'car-front': CarFront,
  'chart-line': ChartLine, house: House, landmark: Landmark, 'hand-coins': HandCoins, activity: Activity, 'arrow-down': ArrowDown, 'arrow-left': ArrowLeft, 'arrow-right': ArrowRight, 'arrow-up': ArrowUp, 'arrow-up-down': ArrowUpDown, box: Box,
  calendar: Calendar, 'pie-chart': ChartPie, 'chevron-down': ChevronDown, 'chevron-left': ChevronLeft, 'chevron-right': ChevronRight, pencil: Pencil,
  'pencil-line': PencilLine, 'folder-pen': FolderPen, sparkles: Sparkles,
  ambulance: Ambulance, apple: Apple, award: Award, baby: Baby, battery: Battery, 'bed-single': BedSingle, beer: Beer, bluetooth: Bluetooth, book: Book,
  briefcase: Briefcase, building: Building, bus: Bus, camera: Camera, 'circle-dollar-sign': CircleDollarSign, 'cooking-pot': CookingPot, cookie: Cookie,
  'corner-down-right': CornerDownRight, 'copy-plus':CopyPlus, dices: Dices, dog: Dog, drama: Drama, drill: Drill, drum: Drum, dumbbell: Dumbbell, 'gamepad-2': Gamepad2,
  'graduation-cap': GraduationCap, 'hand-helping': HandHelping, heart: Heart, 'ice-cream-cone': IceCreamCone, lightbulb: Lightbulb, phone: Phone,
  'piggy-bank': PiggyBank, pill: Pill, pizza: Pizza, plane: Plane, printer: Printer, puzzle: Puzzle, ribbon: Ribbon, 'shield-plus': ShieldPlus,
  tag: Tag, ticket: Ticket, trees: Trees, check: Check, 'link-2': Link2, keyboard: Keyboard, 'corner-down-left': CornerDownLeft,
  bolt: Bolt, 'circle-alert': CircleAlert, 'circle-check': CircleCheck, 'circle-dashed': CircleDashed, 'circle-user': CircleUser, 'circle-x': CircleX,
  database: Database, key: Key, 'shield-check': ShieldCheck,
  banknote: Banknote, 'area-chart': ChartArea, copy: Copy, frown: Frown, 'image-plus': ImagePlus, 'settings-2': Settings2, users: Users,
  'credit-card': CreditCard, download: Download, ellipsis: Ellipsis, 'git-branch': GitBranch, 'hard-drive-upload': HardDriveUpload,
  hash: Hash, info: Info, layers: Layers, 'list-filter': ListFilter, 'log-out': LogOut, map: Map, megaphone: Megaphone, 'message-circle-question': MessageCircleQuestion, palette: Palette, 'panel-left': PanelLeft, plus: Plus,
  'message-square-more': MessageSquareMore,
  'refresh-cw': RefreshCw, search: Search, settings: Settings, shapes: Shapes, store: Store, tags: Tags, 'trash-2': Trash2, 'triangle-alert': TriangleAlert, wallet: Wallet, minus: Minus, x: X,
} as const

export type IconName = keyof typeof icons
type IconColor = 'default' | 'current' | 'white' | 'warning'

export function safeIconName(value: string): IconName {
  return Object.prototype.hasOwnProperty.call(icons, value) ? value as IconName : 'shapes'
}

export function Icon({ name, size = 'md', color = 'default' }: { name: IconName; size?: 'sm' | 'md' | 'lg' | 'xl'; color?: IconColor }) {
  const sizeClass = { sm: 'w-4 h-4', md: 'w-5 h-5', lg: 'w-6 h-6', xl: 'w-8 h-8' }[size]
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

export function Buttonish({ href, icon, children, variant = 'primary', classes, frame, label, action, type = 'button', id, disabled }: {
  href?: string; icon?: IconName; children?: Child; variant?: keyof typeof variants; classes?: string; frame?: string
  label?: string; action?: string; type?: 'button' | 'submit'; id?: string; disabled?:boolean
}) {
  const conflict = classes?.split(/\s+/).some((value) => ['hidden', 'flex'].includes(value))
  const iconOnly = variant === 'icon' || variant === 'icon_inverse'
  const className = ['font-medium whitespace-nowrap', !conflict && 'inline-flex items-center gap-1', !classes?.includes('rounded-full') && 'rounded-lg',
    iconOnly ? 'inline-flex items-center justify-center w-9 h-9' : 'px-3 py-2', 'text-sm', variants[variant],
    disabled && 'opacity-50 cursor-not-allowed', classes].filter(Boolean).join(' ')
  const body = <>{icon && <Icon name={icon} color={variant === 'primary' || variant === 'icon_inverse' ? 'white' : 'default'} />}{children}</>
  return href
    ? <a id={id} href={href} class={className} data-turbo-frame={frame} aria-label={label}>{body}</a>
    : <button id={id} type={type} class={className} data-action={action} data-turbo-frame={frame} aria-label={label} disabled={disabled}>{body}</button>
}

export function TurboFrame({ id, source, loading, refresh, children, classes }: {
  id: string; source?: string; loading?: 'lazy' | 'eager'; refresh?:'morph'; children?: Child; classes?: string
}) {
  return <turbo-frame id={id} src={source} loading={loading} refresh={refresh} class={classes}>{children}</turbo-frame>
}

export function Dialog({ title, children, variant = 'modal', subtitle, header, frame, backHref, reloadOnClose = false }: {
  title: Child; children?: Child; variant?: 'modal' | 'drawer'; subtitle?: string; header?: Child; frame?: string; backHref?: string;reloadOnClose?:boolean
}) {
  const drawer = variant === 'drawer'
  return <TurboFrame id={frame ?? variant}><dialog class={`w-full h-full bg-transparent theme-dark:backdrop:bg-alpha-black-900 backdrop:bg-overlay ${drawer ? 'lg:p-3' : 'lg:p-1'}`}
    data-controller="DS--dialog hotkey" data-DS--dialog-auto-open-value="true" data-DS--dialog-reload-on-close-value={String(reloadOnClose)}
    data-action="mousedown->DS--dialog#clickOutside keydown.esc->DS--dialog#close">
    <div class={`flex h-full w-full ${drawer ? 'items-end justify-end' : 'items-center justify-center'}`}>
      <div class={`flex flex-col bg-container rounded-xl shadow-border-xs mx-3 lg:mx-0 w-full overflow-hidden ${drawer ? 'lg:w-[550px] h-full' : 'max-h-full lg:max-w-[550px]'}`}
        data-DS--dialog-target="content">
        <div class="grow overflow-y-auto py-4 space-y-4 flex flex-col">
          <header class={`px-4 flex flex-col gap-2 ${header ? 'relative' : ''}`}>
            <div class="flex items-center justify-between gap-2">
              {backHref && <Buttonish href={backHref} frame={frame ?? variant} variant="icon" icon="arrow-left" label="Back to account types" />}
              {header ? <h2 class="sr-only">{title}</h2> : <h2 class={drawer ? 'font-medium text-primary text-lg' : 'font-medium text-primary'}>{title}</h2>}
              <Buttonish icon="x" variant="icon" classes={header ? 'ml-auto absolute top-3 right-3 z-10' : 'ml-auto'} action="DS--dialog#close" label="Close" />
            </div>
            {header}
            {subtitle && <p class="text-sm text-secondary">{subtitle}</p>}
          </header>
          <div class="px-4 grow">{children}</div>
        </div>
      </div>
    </div>
  </dialog></TurboFrame>
}

export function FilledIcon({ icon, color }: { icon: IconName; color?:string }) {
  const tint = color && `color-mix(in oklab, ${color} 10%, transparent)`
  return <div class={'flex items-center justify-center shrink-0 rounded-lg h-8 w-8 '+(color?'border':'bg-container-inset text-primary')}
    style={color ? {color,backgroundColor:tint,borderColor:tint} : undefined}>
    <Icon name={icon} color="current" />
  </div>
}
