import type { User } from '../../../config/worker_types'
import { Buttonish, Icon } from '../../components/DS/buttonish'
import { onboardingGoals } from '../../models/user/onboarding'

export function OnboardingGoals({user}:{user:User}) {
  const selected = new Set<string>(JSON.parse(user.goals))
  return <div class="grow max-w-lg w-full mx-auto bg-surface flex flex-col justify-center md:py-0 py-6 px-4 md:px-0">
    <div class="space-y-1 mb-6 text-center">
      <h1 class="text-2xl font-medium">What brings you to iFinance?</h1>
      <p class="text-secondary text-sm">Select one or more goals that you have with using iFinance as your personal finance tool.</p>
    </div>
    <form method="post" action={`/users/${user.id}`}>
      <input type="hidden" name="_method" value="patch" />
      <input type="hidden" name="user[redirect_to]" value="home" />
      <input type="hidden" name="user[set_onboarding_goals_at]" value="1" />
      <input type="hidden" name="user[onboarded_at]" value="1" />
      <div class="space-y-3">
        {onboardingGoals.map(({id,label,icon})=><label class="flex items-center gap-2.5 p-4 rounded-lg border border-tertiary cursor-pointer hover:bg-container transition-colors has-checked:bg-container has-checked:border-primary has-focus-visible:outline-2">
          <input type="checkbox" name="user[goals][]" value={id} checked={selected.has(id)} class="sr-only" />
          <Icon name={icon} /><span class="text-primary text-sm">{label}</span>
        </label>)}
      </div>
      <div class="mt-6"><Buttonish type="submit" classes="w-full justify-center">Next</Buttonish></div>
    </form>
  </div>
}
