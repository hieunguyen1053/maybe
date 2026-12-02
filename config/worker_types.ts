import type { FinanceCompute } from '../app/services/finance_compute'

export type Scope = 'read' | 'read_write'
export type User = { id: string; email: string; name: string; first_name?:string|null; last_name?:string|null; role: 'owner' | 'member'; active:number; otp_secret: string | null; otp_required:number; theme: 'system' | 'light' | 'dark'; show_sidebar: number; default_period: string; onboarded_at:string|null; goals:string; rule_prompts_disabled:number; rule_prompt_dismissed_at:string|null }
export type Actor = Pick<User, 'id' | 'email' | 'name' | 'role' | 'theme' | 'show_sidebar' | 'default_period'>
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
  Variables: { user: User; sessionDigest: string; ledgerRevision?: number; sidebarTab?: string; apiScope: Scope; apiFamilyId: string; apiKey: { name: string; created_at: string; last_used_at: string | null } | null }
}
