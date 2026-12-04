import type { FinanceCompute } from '../app/services/finance_compute'
import type { SyncVisibility } from '../app/models/sync'

export type Scope = string
export type User = {
  id:string; email:string; name:string; first_name?:string|null; last_name?:string|null; role:'owner'|'member'; active:number
  otp_secret:string|null; otp_required:number; theme:'system'|'light'|'dark'; show_sidebar:number; default_period:string
  onboarded_at:string|null; goals:string; set_onboarding_preferences_at?:string|null; set_onboarding_goals_at?:string|null
  rule_prompts_disabled:number; rule_prompt_dismissed_at:string|null; family_locale?:string
}
export type Actor = Pick<User, 'id' | 'email' | 'name' | 'role' | 'theme' | 'show_sidebar' | 'default_period' | 'family_locale'>
export type ImpersonationContext = {
  active?:{id:string;name:string;email:string}
  joinable:{id:string;name:string;email:string}[]
  members:{id:string;name:string;email:string}[]
  approval?:{id:string;status:'pending'|'in_progress';ownerName:string;ownerEmail:string}
}
export type JobMessage = { id: string }

export interface Bindings {
  DB: D1Database
  ASSETS: Fetcher
  COMPUTE: DurableObjectNamespace<FinanceCompute>
  JOBS: Queue<JobMessage>
  OPENAI_MODEL?: string
  OPENAI_API_KEY?: { get(): Promise<string> }
  API_KEY_ENCRYPTION_KEY?: string | { get(): Promise<string> }
}
export type Environment = {
  Bindings: Bindings
  Variables: { user: User; trueUser?:User; impersonation?:ImpersonationContext; sessionId:string; sessionDigest: string; ledgerRevision?: number; sidebarTab?: string; previousPath?: string; syncVisibility?:Promise<SyncVisibility>
    apiScope: Scope; apiFamilyId: string; apiKey: { name: string; created_at: string; last_used_at: string | null } | null }
}
