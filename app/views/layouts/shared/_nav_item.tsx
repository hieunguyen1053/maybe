import { Icon, type IconName } from '../../../components/DS/buttonish'

export function NavItem({ href, name, icon, active }: { href: string; name: string; icon: IconName; active: boolean }) {
  return <a href={href} class="space-y-1 group block relative pb-1" aria-current={active ? 'page' : undefined}>
    <div class="grow flex flex-col lg:flex-row gap-1 items-center">
      <div class={`w-4 h-1 lg:w-1 lg:h-4 rounded-bl-sm rounded-br-sm lg:rounded-tr-sm lg:rounded-br-sm lg:rounded-bl-none ${active ? 'bg-nav-indicator' : ''}`}></div>
      <div class={`w-8 h-8 flex items-center justify-center mx-auto rounded-lg ${active ? 'bg-container shadow-xs text-primary' : 'group-hover:bg-surface-hover text-secondary'}`}>
        <Icon name={icon} color={active ? 'current' : 'default'} />
      </div>
    </div>
    <div class="grow flex justify-center lg:pl-2"><p class={`font-medium text-[11px] ${active ? 'text-primary' : 'text-secondary'}`}>{name}</p></div>
  </a>
}
