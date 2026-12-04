import type { Child } from 'hono/jsx'
import type { User } from '../../../config/worker_types'
import { SettingsNav, SettingsNavFooter } from '../settings/_settings_nav'
import { Document } from './application'

export function SettingsLayout({title,user,sessionId,path,previous,nonce,flash,flashError,revision,topBanner,children}: {
  title:string; user:User; sessionId:string; path:string; previous:string; nonce?:string; flash?:string; flashError?:boolean; revision?:number; topBanner?:Child; children:Child
}) {
  const liveAccounts = path==='/accounts' && revision!==undefined
  return <Document title={title} theme={user.theme} nonce={nonce} flash={flash} flashError={flashError} user={user} topBanner={topBanner}>
    <div class="flex flex-col lg:flex-row h-full bg-surface" data-controller={liveAccounts?'ledger-updates':undefined}
      data-ledger-updates-revision-value={liveAccounts?revision:undefined} data-app-layout-user-id-value={liveAccounts?user.id:undefined}>
      <div class="p-4 w-full md:w-96 shrink-0 lg:h-full lg:overflow-y-auto"><SettingsNav path={path} previous={previous} sessionId={sessionId} /></div>
      <main class="px-4 pt-2 md:py-4 md:px-10 grow flex min-h-0 overflow-y-auto">
        <div class="relative max-w-4xl mx-auto flex flex-col w-full">
          <div class="grow space-y-4 overflow-y-auto -mx-1 px-1 pb-12">
            <div class="space-y-4" data-ledger-updates-content={liveAccounts?'true':undefined}>{children}</div>
            <SettingsNavFooter path={path} mobile />
          </div>
          <div class="mt-4"><SettingsNavFooter path={path} /></div>
        </div>
      </main>
    </div>
  </Document>
}
