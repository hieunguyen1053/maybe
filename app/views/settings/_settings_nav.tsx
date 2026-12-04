import { Icon, type IconName } from '../../components/DS/buttonish'

type Item = { label:string; href:string; icon:IconName }
const account:Item = {label:'Account',href:'/settings/profile',icon:'circle-user'}
const preferences:Item = {label:'Preferences',href:'/settings/preferences',icon:'bolt'}
const security:Item = {label:'Security',href:'/settings/security',icon:'shield-check'}
const apiKey:Item = {label:'API Key',href:'/settings/api_key',icon:'key'}
const hosting:Item = {label:'Self hosting',href:'/settings/hosting',icon:'database'}
const accounts:Item = {label:'Accounts',href:'/accounts',icon:'layers'}
const imports:Item = {label:'Imports',href:'/imports',icon:'download'}
const transactions:Item[] = [
  {label:'Tags',href:'/tags',icon:'tags'}, {label:'Categories',href:'/categories',icon:'shapes'},
  {label:'Rules',href:'/rules',icon:'git-branch'}, {label:'Merchants',href:'/family_merchants',icon:'store'},
]
const more:Item[] = [
  {label:"What's new",href:'/changelog',icon:'box'}, {label:'Feedback',href:'/feedback',icon:'megaphone'},
]
const sections = [
  {title:'General',items:[account,preferences,security,apiKey,hosting,accounts,imports]},
  {title:'Transactions',items:transactions}, {title:'More',items:more},
]
const pageOrder = [account,preferences,security,hosting,apiKey,accounts,imports,...transactions,...more]

export function isSettingsPage(path:string) {
  return pageOrder.some(({href})=>href===path) || ['/settings/members','/settings/api_key/new','/mfa/new'].includes(path)
}

function SettingsLink({ item,path }: {item:Item;path:string}) {
  const active = path===item.href ||
    (item.href===account.href && path==='/settings/members') ||
    (item.href===apiKey.href && path==='/settings/api_key/new') ||
    (item.href===security.href && path==='/mfa/new')
  return <a href={item.href} aria-current={active?'page':undefined}
    class={'flex items-center gap-2 whitespace-nowrap px-3 py-2 rounded-lg text-sm '+(active?'text-primary bg-container shadow-border-xs':'text-secondary hover:bg-surface-hover')}>
    <Icon name={item.icon} />{item.label}
  </a>
}

function Logout({sessionId}:{sessionId:string}) {
  return <form method="post" action={`/sessions/${sessionId}`}>
    <input type="hidden" name="_method" value="delete" />
    <button type="submit" class="flex items-center gap-2 px-3 py-2 rounded-lg whitespace-nowrap text-sm text-destructive hover:bg-surface-hover w-full">
      <Icon name="log-out" color="current" />Logout
    </button>
  </form>
}

export function SettingsNav({path,previous,sessionId}:{path:string;previous:string;sessionId:string}) {
  const back = <a href={previous} class="flex items-center gap-2 px-3 py-2 text-sm font-medium whitespace-nowrap rounded-lg hover:bg-surface-hover"><Icon name="chevron-left" />Back</a>
  return <div class="space-y-4">
    <div class="hidden lg:flex items-center gap-2 p-1.5">
      {back}<a href={previous} class="uppercase bg-surface-inset-hover rounded-sm px-1 py-0.5 text-xs text-secondary shadow-sm pointer-events-none"
        tabIndex={-1} aria-hidden="true" data-controller="hotkey" data-hotkey="Escape"><kbd>esc</kbd></a>
    </div>
    <nav class="space-y-4 hidden md:block" aria-label="Settings">
      {sections.map(({title,items})=><section class="space-y-2">
        <div class="flex items-center gap-2 px-3"><h3 class="uppercase text-secondary font-medium text-xs whitespace-nowrap">{title}</h3>
          <hr class="w-full border-tertiary" /></div>
        <ul class="space-y-1">{items.map((item)=><li><SettingsLink item={item} path={path} /></li>)}</ul>
      </section>)}
      <Logout sessionId={sessionId} />
    </nav>
    <nav id="mobile-settings-nav" class="overflow-x-auto md:hidden" aria-label="Settings" data-controller="preserve-scroll scroll-on-connect">
      <ul class="flex items-center gap-1"><li>{back}</li>
        {sections.flatMap(({items})=>items).map((item)=><li><SettingsLink item={item} path={path} /></li>)}
        <li><Logout sessionId={sessionId} /></li>
      </ul>
    </nav>
  </div>
}

export function SettingsNavFooter({path, mobile=false}:{path:string;mobile?:boolean}) {
  const index = pageOrder.findIndex(({href})=>href===path)
  if (index<0) return null
  return <nav class={mobile?'md:hidden flex flex-col gap-4':'hidden md:flex justify-between gap-4'} aria-label="Adjacent settings">
    {[-1,1].map((direction)=>{
      const item = pageOrder[index+direction]
      const previous = direction===-1
      return item && <a href={item.href} class="flex items-center justify-between gap-4 w-full bg-container hover:bg-container-inset rounded-xl border border-alpha-black-25 shadow-xs py-3 px-4 md:p-4">
        {previous&&<Icon name="arrow-left" />}
        <span class={previous?'text-right':'grow'}><span class="block text-sm text-secondary">{previous?'Back':'Next'}</span>
          <span class="block text-sm font-medium text-primary">{item.label}</span></span>
        {!previous&&<Icon name="arrow-right" />}
      </a>
    })}
  </nav>
}
