import type { Child } from 'hono/jsx'
import { Icon, type IconName } from './buttonish'

export type MenuItem = {
  text: string
  href: string
  icon?: IconName
  method?: 'get' | 'post' | 'put' | 'delete'
  confirm?: string
  frame?: string
  destructive?: boolean
}

export function Menu({ items, label = 'More actions', children, placement = 'bottom-end', offset = 12,
  variant = 'icon', buttonText = 'New', buttonIcon = 'plus' }: {
  items: MenuItem[]; label?: string; children?: Child; placement?: string; offset?: number
  variant?: 'icon' | 'button'; buttonText?: string; buttonIcon?: IconName
}) {
  return <div data-controller="DS--menu" data-DS--menu-placement-value={placement} data-DS--menu-offset-value={offset}>
    {variant === 'icon'
      ? <button type="button" data-DS--menu-target="button" aria-label={label}
          class="inline-flex h-9 w-9 items-center justify-center rounded-lg hover:bg-gray-100 theme-dark:hover:bg-gray-700"><Icon name="ellipsis" /></button>
      : <button type="button" data-DS--menu-target="button" class="inline-flex items-center gap-1 rounded-lg bg-gray-50 px-3 py-2 text-sm font-medium text-primary hover:bg-gray-100 theme-dark:bg-gray-700 theme-dark:hover:bg-gray-600">
          <Icon name={buttonIcon} />{buttonText}</button>}
    <div data-DS--menu-target="content" class="px-2 lg:px-0 max-w-full hidden z-50">
      <div class="mx-auto min-w-[200px] shadow-border-xs bg-container rounded-lg">
        <div class="py-1">
          {items.map((item) => <MenuItemRow item={item} />)}
          {children}
        </div>
      </div>
    </div>
  </div>
}

function MenuItemRow({ item }: { item: MenuItem }) {
  const destructive = item.destructive || item.method === 'delete'
  const classes = `flex items-center gap-2 p-2 rounded-md w-full text-left text-sm ${destructive
    ? 'text-destructive hover:bg-red-tint-5 theme-dark:hover:bg-red-tint-10'
    : 'text-primary hover:bg-container-hover'}`
  const content = <>{item.icon && <Icon name={item.icon} color={destructive ? 'current' : 'default'} />}<span>{item.text}</span></>
  if (item.method === 'post') return <div class="px-1"><form method="post" action={item.href} data-turbo-confirm={item.confirm}>
    <button type="submit" class={classes}>{content}</button>
  </form></div>
  return <div class="px-1"><a href={item.href} data-turbo-method={item.method === 'delete' || item.method === 'put' ? item.method : undefined}
    data-turbo-confirm={item.confirm} data-turbo-frame={item.frame} class={classes}>{content}</a></div>
}
