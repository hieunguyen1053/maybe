import type { Child, FC } from 'hono/jsx'
import type { Account } from '../../models/ledger'
import { currencyData, currencyOptions, currencyStep, formatMoney, Money } from '../../../lib/money'
import { Tooltip } from '../../components/DS/tooltip'
import type { Actor } from '../../../config/worker_types'

import { Buttonish, Icon, TurboFrame, type IconName } from '../../components/DS/buttonish'
import { AccountSidebarTabs } from '../accounts/_account_sidebar_tabs'
import { UserMenu } from '../users/_user_menu'
import { NavItem } from './shared/_nav_item'
import type { AccountBalance } from '../../services/finance_compute'

type RulePrompt = { categoryId:string; categoryName:string }

const nav: { href: string; name: string; icon: IconName }[] = [
  { href: '/', name: 'Home', icon: 'pie-chart' },
  { href: '/transactions', name: 'Transactions', icon: 'credit-card' },
  { href: '/budgets', name: 'Budgets', icon: 'map' },
]

function activeRoute(path: string, link: string) { return path === link || (link !== '/' && path.startsWith(link + '/')) }

export function Brand({ classes }: { classes?: string }) {
  return <img src="/ifinance-logo.svg" alt="iFinance" class={`shrink-0 object-contain ${classes ?? 'w-9 h-9'}`} />
}

export function Document({ title, theme = 'system', flash, frame, nonce, user, cta, children }: {
  title: string; flash?: string; theme?: string; frame?: 'modal' | 'drawer'; nonce?: string; user?:Actor; cta?:RulePrompt; children?: Child
}) {
  return <html lang="en" data-theme={theme} data-controller="theme" data-theme-user-preference-value={theme}
    class="h-full text-primary overflow-hidden lg:overflow-auto font-sans">
    <head>
      <title>{title} · iFinance</title>
      <meta charset="utf-8" />
      <meta name="csrf-token" content="" />
      {nonce && <meta name="csp-nonce" content={nonce} />}
      <meta name="turbo-refresh-method" content="morph" />
      <meta name="turbo-refresh-scroll" content="preserve" />
      <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover" />
      <meta name="mobile-web-app-capable" content="yes" />
      <meta name="apple-mobile-web-app-capable" content="yes" />
      <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
      <meta name="apple-mobile-web-app-title" content="iFinance" />
      <meta name="theme-color" content="#F9F9F9" />
      <meta name="robots" content="noindex" />
      <link rel="manifest" href="/manifest" />
      <link rel="icon" type="image/svg+xml" href="/ifinance-logo.svg" />
      <link rel="apple-touch-icon" href="/ifinance-logo.svg" />
      <link rel="stylesheet" href="/ifinance.css" data-turbo-track="reload" />
      <script type="module" src="/ifinance.js" data-turbo-track="reload"></script>
    </head>
    <body class="h-full overflow-hidden lg:overflow-auto antialiased">
      <div class="fixed z-50 top-6 md:top-4 left-1/2 -translate-x-1/2 w-full md:w-80 px-4 md:px-0 mx-auto md:mx-0 md:right-auto mt-safe">
        <div id="notification-tray" class="space-y-1 w-full">{flash && <Notice message={flash} />}<div id="cta">
          {user&&cta&&<section class="rounded-xl border border-secondary bg-container shadow-border-xs p-4 text-sm">
            <p class="font-medium">Updated to {cta.categoryName}</p>
            <p class="text-secondary mt-1">Create a rule to automatically categorize similar transactions.</p>
            <div class="mt-3 flex items-center justify-between gap-3">
              <form method="post" action={`/users/${user.id}/rule_prompt_settings`} data-turbo-frame="_top" class="flex items-center gap-2">
                <input type="hidden" name="user[rule_prompt_dismissed_at]" value={new Date().toISOString()} />
                <input type="hidden" name="user[rule_prompts_disabled]" value="0" />
                <label class="flex items-center gap-1 text-xs text-secondary"><input type="checkbox" name="user[rule_prompts_disabled]" value="1" />Don't show again</label>
                <button class="button-secondary" type="submit">Dismiss</button>
              </form>
              <Buttonish href={`/rules/new?resource_type=transaction&action_type=set_transaction_category&action_value=${encodeURIComponent(cta.categoryId)}`}
                frame="modal" variant="outline">Create rule</Buttonish>
            </div>
          </section>}
        </div></div>
      </div>
      {frame !== 'modal' && <TurboFrame id="modal" />}
      {frame !== 'drawer' && <TurboFrame id="drawer" />}
      {children}
      <dialog id="confirm-dialog" class="m-auto w-[calc(100%-2rem)] max-w-sm rounded-xl bg-container p-0 text-primary shadow-border-xs backdrop:bg-overlay"
        data-controller="confirm-dialog">
        <form method="dialog" class="space-y-4 p-4">
          <div class="space-y-2">
            <div class="flex items-center justify-between gap-2">
              <h2 class="font-medium" data-confirm-dialog-target="title">Are you sure?</h2>
              <button type="submit" value="cancel" class="button-secondary" aria-label="Close confirmation"><Icon name="x" size="sm" /></button>
            </div>
            <p class="text-sm text-secondary" data-confirm-dialog-target="subtitle">This action cannot be undone.</p>
          </div>
          <div class="space-y-2">
            {(['primary', 'outline-destructive', 'destructive'] as const).map((variant) =>
              <button type="submit" value="confirm" data-confirm-dialog-target="confirmButton" data-variant={variant}
                class={variant === 'destructive' ? 'danger w-full' : variant === 'outline-destructive' ? 'button-secondary w-full' : 'button w-full'} hidden>
                Confirm
              </button>)}
          </div>
        </form>
      </dialog>
    </body>
  </html>
}

export function Page({ title, user, path = '/', flash, accounts = [], householdCurrency = 'VND', sidebarTab, ledgerRevision, frame, nonce, cta, rightPanel, children }: {
  title: string; user?: Actor; path?: string; flash?: string; accounts?: AccountBalance[]; sidebarTab?: string
  householdCurrency?: string; ledgerRevision?:number; frame?: 'modal' | 'drawer'; nonce?: string; cta?:RulePrompt; rightPanel?: Child; children?: Child
}) {
  const sync = ledgerRevision!==undefined && !frame && !path.startsWith('/onboarding')
  const liveContent = sync && (path==='/' || path==='/accounts' || /^\/accounts\/[^/]+$/.test(path))
  const main = <main class={`px-3 lg:px-10 py-4 w-full mx-auto max-w-5xl ${rightPanel ? 'min-w-0 md:overflow-y-auto' : 'grow overflow-y-auto'}`}
    data-app-layout-target="content" data-ledger-updates-content={liveContent?'true':undefined}>
    <div class="hidden lg:flex gap-2 items-center justify-between mb-6"><div class="flex items-center gap-2">
      <Buttonish variant="icon" icon="panel-left" action="app-layout#toggleLeftSidebar" label="Toggle sidebar" />
      <div class="py-2 flex items-center gap-2"><a href="/" class="text-sm text-gray-500 font-medium">Home</a><Icon name="chevron-right" size="sm" />
        <span class="text-primary font-medium text-sm">{title}</span></div>
    </div></div>
    {children}
  </main>
  return <Document title={title} theme={user?.theme} flash={flash} frame={frame} nonce={nonce} user={user} cta={cta}>
    {user ? <div class="flex flex-col lg:flex-row h-full bg-surface" data-controller={sync?'app-layout ledger-updates':'app-layout'}
      data-ledger-updates-revision-value={sync?ledgerRevision:undefined}
      data-app-layout-expanded-sidebar-class="w-full" data-app-layout-collapsed-sidebar-class="w-0" data-app-layout-user-id-value={user.id}>
      <div class="hidden fixed inset-0 bg-surface z-20 h-full w-full pt-[calc(env(safe-area-inset-top)+0.75rem)] pr-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pl-3 overflow-y-auto transition-all duration-300"
        data-app-layout-target="mobileSidebar">
        <div class="mb-2"><Buttonish variant="icon" icon="x" action="app-layout#closeMobileSidebar" label="Close sidebar" /></div>
        <AccountSidebarTabs accounts={accounts} currency={householdCurrency} path={path} mobile tab={sidebarTab} />
      </div>
      <nav class="lg:hidden flex justify-between items-center p-3">
        <Buttonish variant="icon" icon="panel-left" action="app-layout#openMobileSidebar" label="Open sidebar" />
        <a href="/" class="block"><Brand /></a><UserMenu user={user} path={path} />
      </nav>
      <div class="hidden lg:block"><nav class="h-full flex flex-col shrink-0 w-[84px] py-4 mr-3">
        <div class="pl-2 mb-3"><a href="/" class="flex justify-center"><Brand /></a></div>
        <ul class="space-y-0.5">{nav.map((item) => <li><NavItem {...item} active={activeRoute(path, item.href)} /></li>)}</ul>
        <div class="pl-2 mt-auto mx-auto flex flex-col gap-2"><Buttonish href="/feedback" variant="icon" icon="message-circle-question" label="Feedback" /><UserMenu user={user} path={path} /></div>
      </nav></div>
      <div class={`hidden lg:block py-4 overflow-y-auto shrink-0 max-w-[320px] transition-all duration-300 ${user.show_sidebar ? 'w-full' : 'w-0'}`}
        data-app-layout-target="leftSidebar">
        <div class="h-full flex flex-col"><div class="overflow-y-auto grow"><AccountSidebarTabs accounts={accounts} currency={householdCurrency} path={path} tab={sidebarTab} /></div></div>
      </div>
      {rightPanel ? <div class="min-h-0 min-w-0 grow overflow-y-auto md:grid md:grid-cols-[minmax(0,1fr)_clamp(14rem,25vw,22rem)] md:grid-rows-[minmax(0,1fr)] md:overflow-hidden">
        {main}{rightPanel}
      </div> : main}
      <nav class="lg:hidden bg-surface shrink-0 z-10 pb-[env(safe-area-inset-bottom)] border-t border-tertiary flex justify-around">
        {nav.map((item) => <NavItem {...item} active={activeRoute(path, item.href)} />)}
      </nav>
    </div> : children}
  </Document>
}

export function Heading({ title, description, children }: { title: string; description?: string; children?: Child }) {
  return <header class="mb-1 flex flex-wrap items-center justify-between gap-4"><div><h1>{title}</h1>
    {description && <p class="mt-2 text-sm text-secondary">{description}</p>}</div>
    {children && <div class="flex flex-wrap items-center gap-2">{children}</div>}
  </header>
}

export const Panel: FC<{ title?: string; children?: Child }> = ({ title, children }) =>
  <section class="panel">{title && <h2 class="mb-4">{title}</h2>}{children}</section>

export function Notice({ message, error = false }: { message?: string; error?: boolean }) {
  return message ? <p role={error ? 'alert' : 'status'} class={'rounded-xl border px-4 py-3 text-sm ' + (error ? 'border-red-200 bg-red-50 text-red-800' : 'border-blue-200 bg-blue-50 text-blue-800')}>{message}</p> : null
}

type FieldProps = { id?: string; label: string; name: string; type?: string; value?: string; required?: boolean; disabled?: boolean; autocomplete?: string; placeholder?: string; min?: number | string; max?: number | string; step?: string | number; minLength?: number; maxLength?: number; inputMode?: 'decimal' | 'numeric'; accept?: string; pattern?: string; 'data-auto-submit-form-target'?: string; 'data-action'?: string; 'data-rule-condition-target'?: string; 'data-color-avatar-target'?: string }
export function Field({ id, label, name, type = 'text', ...props }: FieldProps) {
  return <label class="grid gap-1.5"><span class="text-sm font-medium">{label}</span><input id={id ?? name.replace(/[^a-zA-Z0-9_-]/g,'_')} name={name} type={type} {...props} /></label>
}

export function MoneyField({ name, currencyName='currency', label, labelTooltip, value, currency='VND', required, disabled,
  disableCurrency, min=-99999999999999, max=99999999999999, autoSubmit, containerClass='', inputClass='', ariaLabel }: {
  name:string; currencyName?:string; label?:string; labelTooltip?:string; value?:string|number; currency?:string; required?:boolean; disabled?:boolean
  disableCurrency?:boolean; min?:number|string; max?:number|string|null; autoSubmit?:boolean
  containerClass?:string; inputClass?:string; ariaLabel?:string
}) {
  const code=currencyData(currency)
  const inputValue=value===undefined||value===null||value===''?'':new Money(String(value)).toFixed(code.default_precision)
  const autoTarget=autoSubmit?'auto':undefined
  const id=name.replace(/[^a-zA-Z0-9_-]/g,'_')
  const fieldLabel = label && <label class="form-field__label" for={id}>{label}{required&&<span class="text-red-500 ml-0.5">*</span>}</label>
  return <div class={'form-field '+containerClass} data-controller="money-field">
    {labelTooltip ? <div class="flex items-center justify-between">{fieldLabel}<Tooltip text={labelTooltip} /></div> : fieldLabel}
    <div class="form-field__body"><div class="flex items-center gap-1">
      <div class="flex grow items-center gap-1"><span class="text-subdued text-sm" data-money-field-target="symbol">{code.symbol}</span>
        <input class={'form-field__input '+inputClass} id={id} name={name} type="number" value={inputValue} min={min} max={max??undefined} step={currencyStep(currency)}
          aria-label={ariaLabel??label}
          required={required} disabled={disabled} data-money-field-target="amount" data-auto-submit-form-target={autoTarget} />
      </div>
      {disableCurrency?<span class="w-fit px-2 py-1.5 text-sm text-subdued">{code.iso_code}</span>:
        <select class="w-fit pr-5 form-field__input" name={currencyName} value={currency}
          data-money-field-target="currency" data-action="change->money-field#handleCurrencyChange" data-auto-submit-form-target={autoTarget}>
          {currencyOptions().map((option)=><option value={option.value} selected={option.value===currency}>{option.value}</option>)}
        </select>}
    </div></div>
  </div>
}

type Option = { value: string; label: string }
export function Select({ label, name, options, selected, placeholder, required, disabled, 'data-action': action, 'data-rule-condition-target': conditionTarget, 'data-auto-submit-form-target': autoSubmitTarget }: {
  label: string; name: string; options: Option[]; selected?: string | null; placeholder?: string; required?: boolean; disabled?:boolean
  'data-action'?: string; 'data-rule-condition-target'?:string; 'data-auto-submit-form-target'?:string
}) {
  return <label class="grid gap-1.5"><span class="text-sm font-medium">{label}</span>
    <select name={name} aria-label={label} required={required} disabled={disabled} data-action={action} data-rule-condition-target={conditionTarget}
      data-auto-submit-form-target={autoSubmitTarget}>
      {placeholder !== undefined && <option value="" selected={!selected}>{placeholder}</option>}
      {options.map((item) => <option value={item.value} selected={item.value === selected}>{item.label}</option>)}
    </select>
  </label>
}

export function Empty({ children }: { children?: Child }) {
  return <p class="py-5 text-sm text-secondary">{children}</p>
}

export function resourceDeletionConfirm(resource: string, highSeverity = false) {
  const title = resource.replace(/\b[a-z]/g, (letter) => letter.toUpperCase())
  return JSON.stringify({
    title: `Delete ${title}?`,
    body: `Are you sure you want to delete ${resource.toLowerCase()}? This is not reversible.`,
    confirmText: `Delete ${title}`,
    variant: highSeverity ? 'destructive' : 'outline-destructive',
  })
}

export function PostButton({ action, children, danger, fields = {}, confirm }: { action: string; children?: Child; danger?: boolean; fields?: Record<string, string>; confirm?:string }) {
  return <form method="post" action={action} data-turbo-confirm={confirm}>
    {Object.entries(fields).map(([name, value]) => <input type="hidden" name={name} value={value} />)}
    <button class={danger ? 'danger' : 'button-secondary'} type="submit">{children}</button>
  </form>
}

export function accountOptions(accounts: Account[]) { return accounts.map((a) => ({ value: a.id, label: `${a.name} · ${a.currency}` })) }
export function itemOptions(items: { id: string; name: string }[]) { return items.map(({ id, name }) => ({ value: id, label: name })) }

export function displayDate(day: string) {
  return day.slice(0, 10).split('-').reverse().join('/')
}

const longDateFormat = new Intl.DateTimeFormat('en-US', { month: 'long', day: '2-digit', year: 'numeric', timeZone: 'UTC' })

export function displayLongDate(day: string) {
  return longDateFormat.format(new Date(day.slice(0, 10) + 'T00:00:00Z'))
}

export function flowMoney(amount: string, code: string) {
  const value = new Money(amount)
  return (value.lt(0) ? '+' : value.gt(0) ? '−' : '') + formatMoney(value.abs(), code)
}
