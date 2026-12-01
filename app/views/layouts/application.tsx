import type { Child, FC } from 'hono/jsx'
import { accountTypes, type Account, type Category, type Merchant, type Tag } from '../../models/ledger'
import { today } from '../../models/application_record'
import { currencyOptions, formatMoney, Money } from '../../../lib/money'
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

export function Page({ title, user, path = '/', flash, accounts = [], sidebarTab, frame, nonce, cta, children }: {
  title: string; user?: Actor; path?: string; flash?: string; accounts?: AccountBalance[]; sidebarTab?: string
  frame?: 'modal' | 'drawer'; nonce?: string; cta?:RulePrompt; children?: Child
}) {
  return <Document title={title} theme={user?.theme} flash={flash} frame={frame} nonce={nonce} user={user} cta={cta}>
    {user ? <div class="flex flex-col lg:flex-row h-full bg-surface" data-controller="app-layout"
      data-app-layout-expanded-sidebar-class="w-full" data-app-layout-collapsed-sidebar-class="w-0" data-app-layout-user-id-value={user.id}>
      <div class="hidden fixed inset-0 bg-surface z-20 h-full w-full pt-[calc(env(safe-area-inset-top)+0.75rem)] pr-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] pl-3 overflow-y-auto transition-all duration-300"
        data-app-layout-target="mobileSidebar">
        <div class="mb-2"><Buttonish variant="icon" icon="x" action="app-layout#closeMobileSidebar" label="Close sidebar" /></div>
        <AccountSidebarTabs accounts={accounts} path={path} mobile tab={sidebarTab} />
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
        <div class="h-full flex flex-col"><div class="overflow-y-auto grow"><AccountSidebarTabs accounts={accounts} path={path} tab={sidebarTab} /></div></div>
      </div>
      <main class="grow overflow-y-auto px-3 lg:px-10 py-4 w-full mx-auto max-w-5xl" data-app-layout-target="content">
        <div class="hidden lg:flex gap-2 items-center justify-between mb-6"><div class="flex items-center gap-2">
          <Buttonish variant="icon" icon="panel-left" action="app-layout#toggleLeftSidebar" label="Toggle sidebar" />
          <div class="py-2 flex items-center gap-2"><a href="/" class="text-sm text-gray-500 font-medium">Home</a><Icon name="chevron-right" size="sm" />
            <span class="text-primary font-medium text-sm">{title}</span></div>
        </div></div>
        {children}
      </main>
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

type FieldProps = { id?: string; label: string; name: string; type?: string; value?: string; required?: boolean; autocomplete?: string; placeholder?: string; min?: number; max?: number; minLength?: number; maxLength?: number; inputMode?: 'decimal' | 'numeric'; accept?: string; pattern?: string }
export function Field({ id, label, name, type = 'text', ...props }: FieldProps) {
  return <label class="grid gap-1.5"><span class="text-sm font-medium">{label}</span><input id={id ?? name.replace(/[^a-zA-Z0-9_-]/g,'_')} name={name} type={type} {...props} /></label>
}

type Option = { value: string; label: string }
export function Select({ label, name, options, selected, placeholder, required }: {
  label: string; name: string; options: Option[]; selected?: string | null; placeholder?: string; required?: boolean
}) {
  return <label class="grid gap-1.5"><span class="text-sm font-medium">{label}</span>
    <select name={name} aria-label={label} required={required}>{placeholder !== undefined && <option value="" selected={!selected}>{placeholder}</option>}
      {options.map((item) => <option value={item.value} selected={item.value === selected}>{item.label}</option>)}
    </select>
  </label>
}

export function NoteField({ value }: { value?: string | null }) {
  return <label class="grid gap-1.5 sm:col-span-2"><span class="text-sm font-medium">Notes</span>
    <textarea name="notes" maxLength={4096}>{value ?? ''}</textarea>
  </label>
}

export function Empty({ children }: { children?: Child }) {
  return <p class="py-5 text-sm text-secondary">{children}</p>
}

export function PostButton({ action, children, danger, fields = {} }: { action: string; children?: Child; danger?: boolean; fields?: Record<string, string> }) {
  return <form method="post" action={action}>
    {Object.entries(fields).map(([name, value]) => <input type="hidden" name={name} value={value} />)}
    <button class={danger ? 'danger' : 'button-secondary'} type="submit">{children}</button>
  </form>
}

export function accountOptions(accounts: Account[]) { return accounts.map((a) => ({ value: a.id, label: `${a.name} · ${a.currency}` })) }
export function itemOptions(items: { id: string; name: string }[]) { return items.map(({ id, name }) => ({ value: id, label: name })) }

export function AccountFields({ account }: { account?: Account }) {
  return <>
    <Field label="Name" name="name" value={account?.name} required />
    <Select label="Account type" name="type" selected={account?.type ?? 'depository'}
      options={Object.entries(accountTypes).map(([value, label]) => ({ value, label }))} />
    <Select label="Currency" name="currency" selected={account?.currency ?? 'VND'} options={currencyOptions()} required />
    <Field label="Opening balance" name="opening_balance" inputMode="decimal" value={account?.opening_balance ?? '0'} required />
    <Field label="Opening balance date" name="opening_date" type="date" value={account?.opening_date === '1900-01-01' ? '' : account?.opening_date} />
    {account && <Select label="Status" name="active" selected={String(account.active)} options={[{ value: '1', label: 'Active' }, { value: '0', label: 'Hidden from reports' }]} />}
    <NoteField value={account?.notes} />
  </>
}

export function displayDate(day: string) {
  return day.slice(0, 10).split('-').reverse().join('/')
}

export function flowMoney(amount: string, code: string) {
  const value = new Money(amount)
  return (value.lt(0) ? '+' : value.gt(0) ? '−' : '') + formatMoney(value.abs(), code)
}

export function TransactionFields({ data, accounts, categories, tags, merchants, selectedTags, account }: {
  data?: { name: string; date: string; amount: string; currency?: string; account_id: string; notes: string | null; category_id: string | null; merchant_id: string | null; excluded: number }
  accounts: Account[]; categories: Category[]; tags: Tag[]; merchants: Merchant[]; selectedTags?: string[]; account?: string
}) {
  return <>
    <Field label="Name" name="name" value={data?.name} required />
    <Select label="Account" name="account_id" options={accountOptions(accounts)} selected={data?.account_id ?? account} required />
    <Field label="Date" name="date" type="date" value={data?.date ?? today()} required />
    <Select label="Type" name="nature" selected={data?.amount.startsWith('-') ? 'income' : 'expense'}
      options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }]} />
    <Field label="Amount" name="amount" inputMode="decimal" value={data && new Money(data.amount).abs().toFixed()} required />
    <Select label="Currency" name="currency" selected={data?.currency ?? accounts.find((item) => item.id === (data?.account_id ?? account))?.currency ?? 'VND'} options={currencyOptions()} required />
    <Select label="Category" name="category_id" placeholder="(uncategorized)" options={itemOptions(categories)} selected={data?.category_id} />
    <Select label="Merchant" name="merchant_id" placeholder="(none)" options={itemOptions(merchants)} selected={data?.merchant_id} />
    <label class="flex self-end items-center gap-2 py-2 text-sm"><input type="checkbox" name="excluded" value="1" checked={Boolean(data?.excluded)} /> Exclude from income and expenses</label>
    {!!tags.length && <fieldset class="sm:col-span-2"><legend class="mb-2 text-sm font-medium">Tags</legend>
      <div class="flex flex-wrap gap-3">{tags.map((tag) =>
        <label class="flex items-center gap-1.5 text-sm"><input type="checkbox" name="tag_ids" value={tag.id} checked={selectedTags?.includes(tag.id)} />{tag.name}</label>)}</div></fieldset>}
    <NoteField value={data?.notes} />
  </>
}
