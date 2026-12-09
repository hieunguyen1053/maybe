import type { Child } from 'hono/jsx'

export function SettingsSection({title,subtitle,children}:{title:string;subtitle?:string;children:Child}) {
  return <section class="bg-container shadow-border-xs rounded-xl p-4 space-y-4">
    <div><h2 class="text-lg font-medium text-primary">{title}</h2>{subtitle&&<p class="text-secondary text-sm mt-1">{subtitle}</p>}</div>
    <div>{children}</div>
  </section>
}
