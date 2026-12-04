import type { Child } from 'hono/jsx'
import { accountPageId } from '../../helpers/accounts_helper'
import type { Account } from '../../models/ledger'
import { TurboFrame } from '../DS/buttonish'
import { Tabs } from '../DS/tabs'

type Tab = 'activity' | 'holdings' | 'overview'

export function AccountPage({account,header,chart,content,selectedTab,legacyFrameId}:{
  account:Account; header:Child; chart:Child; content:Record<Tab,Child>; selectedTab?:string; legacyFrameId?:string
}) {
  const tabs:Tab[] = account.type==='investment' ? ['activity','holdings']
    : ['property','vehicle','loan'].includes(account.type) ? ['activity','overview'] : ['activity']
  const active = tabs.find((tab)=>tab===selectedTab)??tabs[0]
  const page = <div class="space-y-4 pb-32" id={legacyFrameId}>
    {header}
    {chart}
    <div class="min-h-[800px]" data-testid="account-details">
      {tabs.length>1 ? <Tabs active={active} urlParamKey="tab" navClass="max-w-fit" buttonClass="px-6"
        tabs={tabs.map((tab)=>({id:tab,name:tab[0].toUpperCase()+tab.slice(1),content:content[tab]}))} /> : content.activity}
    </div>
  </div>
  return legacyFrameId ? page : <TurboFrame id={accountPageId(account.id)}>{page}</TurboFrame>
}
