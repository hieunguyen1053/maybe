import { Buttonish } from '../../components/DS/buttonish'

export type RulePrompt = {categoryId:string;categoryName:string}

export function CategoryRuleCTA({userId,prompt}:{userId?:string;prompt?:RulePrompt}) {
  return <div id="cta">
    {userId&&prompt&&<section class="rounded-xl border border-secondary bg-container shadow-border-xs p-4 text-sm">
      <p class="font-medium">Updated to {prompt.categoryName}</p>
      <p class="text-secondary mt-1">You can create a rule to automatically categorize transactions like this one</p>
      <form method="post" action={`/users/${userId}/rule_prompt_settings`} class="mt-3 space-y-2">
        <input type="hidden" name="_method" value="patch" />
        <input type="hidden" name="user[rule_prompt_dismissed_at]" value={new Date().toISOString()} />
        <input type="hidden" name="user[rule_prompts_disabled]" value="0" />
        <label class="flex items-center gap-2 text-xs text-secondary"><input type="checkbox" name="user[rule_prompts_disabled]" value="1"
          class="checkbox checkbox--light" />Don't show this again</label>
        <div class="flex justify-end gap-2">
          <Buttonish type="submit" variant="secondary">Dismiss</Buttonish>
          <Buttonish href={`/rules/new?resource_type=transaction&action_type=set_transaction_category&action_value=${encodeURIComponent(prompt.categoryId)}`}
            frame="modal">Create rule</Buttonish>
        </div>
      </form>
    </section>}
  </div>
}
