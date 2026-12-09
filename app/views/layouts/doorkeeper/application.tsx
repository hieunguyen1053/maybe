import type { Child } from 'hono/jsx'
import type { User } from '../../../../config/worker_types'
import { Brand, Document, Notice } from '../application'
import { Footer } from '../shared/_footer'

export function OAuthLayout({title,user,notice,nonce,topBanner,headContent,wide=false,children}:{
  title:string;user:User;notice?:string;nonce?:string;topBanner?:Child;headContent?:Child;wide?:boolean;children:Child
}) {
  return <Document title={title} theme={user.theme} nonce={nonce} topBanner={topBanner} headContent={headContent}>
    <div class="flex flex-col h-full px-6 pt-12 bg-surface overflow-y-auto">
      <div class={`grow flex flex-col justify-center w-full ${wide?'max-w-3xl':'max-w-lg'} mx-auto`}>
        <div class="flex flex-col items-center gap-4 mb-6">
          <Brand classes="w-16 h-16" />
          <h2 class="text-3xl font-medium text-primary text-center">iFinance Authorization</h2>
        </div>
        <Notice message={notice} />
        {children}
      </div>
      <Footer />
    </div>
  </Document>
}
