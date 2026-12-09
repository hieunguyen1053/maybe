import type { AppContext } from '../application_controller'
import { hasCategoryRule } from '../../models/rule'
import type { TransactionListItem } from '../../views/transactions/_table'
import { TransactionCategory, transactionCategoryEditable } from '../../views/transactions/_transaction_category'
import { CategoryRuleCTA, type RulePrompt } from '../../views/rules/_category_rule_cta'
import { entryUrl } from '../../views/transactions/_table'

const streamHeaders = { 'Content-Type': 'text/vnd.turbo-stream.html; charset=UTF-8', Vary: 'Accept, Turbo-Frame' }

export async function categoryRulePrompt(c: AppContext, entry: TransactionListItem, previousCategory: string | null): Promise<RulePrompt | undefined> {
  const { category_id: categoryId, category_name: categoryName } = entry
  if (!transactionCategoryEditable(entry) || !categoryId || !categoryName || categoryId === previousCategory) return
  const user = c.get('user')
  const dismissed = user.rule_prompt_dismissed_at ? Date.parse(user.rule_prompt_dismissed_at) : 0
  if (user.rule_prompts_disabled || (dismissed && Date.now() - dismissed < 86_400_000) || await hasCategoryRule(c.env.DB, categoryId)) return
  return { categoryId, categoryName }
}

export function rulePromptRedirect(c: AppContext, id: string, prompt: RulePrompt) {
  const query = new URLSearchParams({ notice: `Updated to ${prompt.categoryName}`,
    cta_category_id: prompt.categoryId, cta_category_name: prompt.categoryName })
  return c.redirect(`/transactions/${id}?${query}`, 303)
}

export function categoryUpdateStream(c: AppContext, entry: TransactionListItem, prompt?: RulePrompt) {
  return c.html(<>
    <turbo-stream action="replace" target={`category_menu_transaction_${entry.transaction_id ?? entry.id}`}><template>
      <TransactionCategory entry={entry} />
    </template></turbo-stream>
    {prompt && <turbo-stream action="replace" target="cta"><template>
      <CategoryRuleCTA userId={c.get('user').id} prompt={prompt} />
    </template></turbo-stream>}
    {entry.transfer_id && c.req.header('Turbo-Frame') === 'drawer' && <turbo-stream action="redirect" target={entryUrl(entry)}
      data-turbo-frame="drawer"><template></template></turbo-stream>}
  </>, 200, streamHeaders)
}
