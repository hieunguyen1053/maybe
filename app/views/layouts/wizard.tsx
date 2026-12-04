import type { Child } from 'hono/jsx'
import type { User } from '../../../config/worker_types'
import { Buttonish, Icon } from '../../components/DS/buttonish'
import { Brand, Document } from './application'
import { Footer } from './shared/_footer'
import { OnboardingNav } from '../onboardings/_onboarding_nav'

export type WizardNavigation = { previous?:string; cancel?:string; navigation?:Child }

export function WizardLayout({user,sessionId,title,theme,nonce,alert,alertIsError,previous,cancel,navigation,previousLink,cancelAction,topBanner,children,footer,mainPadding='pb-32'}: {
  user:User;sessionId:string;title:string;theme?:User['theme'];nonce?:string;alert?:string;alertIsError?:boolean
  previous?:string;cancel?:string;navigation?:Child;previousLink?:Child;cancelAction?:Child;topBanner?:Child;children:Child;footer?:Child;mainPadding?:string
}) {
  return <Document title={title} user={user} theme={theme??user.theme} nonce={nonce} flash={alert} flashError={alertIsError} topBanner={topBanner}>
    <div class="bg-surface flex flex-col h-full">
      <header class="flex items-center justify-between gap-3 p-8">
        {previousLink??<Buttonish variant="icon" icon="arrow-left" href={previous??'/'} label="Back" />}
        {navigation}
        {cancelAction??<Buttonish variant="icon" icon="x" href={cancel??'/'} label="Cancel" />}
      </header>
      <main class={`grow px-8 pt-12 ${mainPadding} overflow-y-auto`}>{children}</main>
      {footer}
    </div>
  </Document>
}

export function Wizard({user,sessionId,title,step,children,theme,nonce,alert,topBanner}: {
  user:User;sessionId:string;title:string;step:1|2|3;children:Child;theme?:User['theme'];nonce?:string;alert?:string;topBanner?:Child
}) {
  const back = step===2?'/onboarding':step===3?'/onboarding/preferences':undefined
  return <WizardLayout user={user} sessionId={sessionId} title={title} theme={theme} nonce={nonce} alert={alert} alertIsError topBanner={topBanner} previous={back} mainPadding="pb-20"
    previousLink={back?undefined:<Brand classes="w-10 h-10" />} navigation={user.role==='owner'&&<OnboardingNav user={user} step={step} />}
    footer={step===3&&<Footer />} cancelAction={<form method="post" action={`/sessions/${sessionId}`}>
      <input type="hidden" name="_method" value="delete" />
      <button type="submit" class="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium hover:bg-surface-hover">
        Sign out <Icon name="log-out" />
      </button>
    </form>}>
    {children}
    {step===1&&<Footer />}
  </WizardLayout>
}
