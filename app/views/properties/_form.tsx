import type { Child } from 'hono/jsx'
import { Buttonish, Dialog } from '../../components/DS/buttonish'
import type { Account } from '../../models/ledger'
import { Notice } from '../layouts/application'
import { PropertyFormTabs, type PropertyTab } from './_form_tabs'

export const propertyFormTitle = 'Enter property manually'

export function PropertyForm({ account, active, action, error, notice, frame, children }: {
  account?:Account; active:PropertyTab; action:string; error?:string; notice?:string; frame?:'_top'; children?:Child
}) {
  return <Dialog title={propertyFormTitle}>
    <div class="flex gap-4">
      <PropertyFormTabs account={account} active={active} />
      <form method="post" action={action} data-turbo-frame={frame} class="min-w-0 flex-1">
        {account && <input type="hidden" name="_method" value="patch" />}
        <div class={`flex min-h-[320px] flex-col ${active==='value'?'gap-4':'gap-2'}`}>
          {notice ? <p role="status" class="rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 theme-dark:border-green-700 theme-dark:bg-green-900 theme-dark:text-green-100">{notice}</p>
            : <Notice message={error} error />}
          {children}
        </div>
        <div class="mt-4 flex justify-end"><Buttonish type="submit">{active==='address'||account?.status==='active'?'Save':'Next'}</Buttonish></div>
      </form>
    </div>
  </Dialog>
}
