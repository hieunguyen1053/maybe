import type { Child } from 'hono/jsx'
const defaultActive = 'bg-white theme-dark:bg-gray-700 text-primary shadow-sm'
const defaultInactive = 'text-secondary hover:bg-surface-inset-hover'

export function Tabs({ tabs, active, sessionKey, urlParamKey, testid, navClass, buttonClass = 'px-2' }: {
  tabs: { id: string; name: string; content: Child }[]; active: string; sessionKey?: string; urlParamKey?: string; testid?: string
  navClass?:string; buttonClass?:string
}) {
  return <div data-controller="DS--tabs" data-testid={testid} data-DS--tabs-session-key-value={sessionKey}
    data-DS--tabs-url-param-key-value={urlParamKey} data-DS--tabs-nav-btn-active-class={defaultActive} data-DS--tabs-nav-btn-inactive-class={defaultInactive}>
    <nav class={['flex bg-surface-inset p-1 rounded-lg mb-4',navClass].filter(Boolean).join(' ')}>
      {tabs.map((tab) => <button id={tab.id} type="button"
        class={`w-full inline-flex justify-center items-center text-sm font-medium ${buttonClass} py-1 rounded-md transition-colors duration-200 ${tab.id === active ? defaultActive : defaultInactive}`}
        data-id={tab.id} data-action="DS--tabs#show" data-DS--tabs-target="navBtn">{tab.name}</button>)}
    </nav>
    {tabs.map((tab) => <div class={tab.id !== active ? 'hidden' : undefined} data-id={tab.id} data-DS--tabs-target="panel">{tab.content}</div>)}
  </div>
}
