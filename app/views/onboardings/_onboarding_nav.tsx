import type { User } from '../../../config/worker_types'
import { Icon } from '../../components/DS/buttonish'

export function OnboardingNav({user,step}:{user:User;step:1|2|3}) {
  const steps = [
    {path:'/onboarding',name:'Setup',complete:Boolean(user.first_name)},
    {path:'/onboarding/preferences',name:'Preferences',complete:Boolean(user.set_onboarding_preferences_at)},
    {path:'/onboarding/goals',name:'Goals',complete:Boolean(user.set_onboarding_goals_at)},
  ]
  return <nav aria-label="Onboarding"><ul class="hidden md:flex items-center gap-2">
    {steps.map(({path,name,complete},index)=>{
      const current = index+1===step
      const finished = complete&&!current
      return <li class="flex items-center gap-2 group"><a href={path} aria-current={current?'step':undefined}
        class={'flex items-center gap-2 text-sm font-medium '+(current?'text-primary':finished?'text-green-600 theme-dark:text-green-400':'text-secondary')}>
        <span class={'w-7 h-7 rounded-full shrink-0 inline-flex items-center justify-center border border-transparent '+
          (current?'bg-surface-inset text-primary':finished?'bg-green-600/10 border-alpha-black-25':'bg-container-inset')}>
          {finished?<Icon name="check" size="sm" color="current" />:index+1}
        </span>{name}</a><hr class="border border-secondary w-12 group-last:hidden" /></li>
    })}
  </ul></nav>
}
