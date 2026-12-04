import { Icon } from '../../../components/DS/buttonish'
import type { User } from '../../../../config/worker_types'
import { OAuthLayout } from '../../layouts/doorkeeper/application'

export function AuthorizationError({user,description,nonce,topBanner}:{user:User;description:string;nonce?:string;topBanner?:import('hono/jsx').Child}) {
  return <OAuthLayout title="Authorization required" user={user} nonce={nonce} topBanner={topBanner}>
    <div class="bg-container rounded-xl p-6 space-y-6">
      <div class="text-center space-y-2">
        <div class="mx-auto w-12 h-12 rounded-full bg-destructive-surface text-destructive flex items-center justify-center mb-4">
          <Icon name="circle-alert" size="lg" color="current" />
        </div>
        <h1 class="text-2xl font-medium text-primary">An error has occurred</h1>
      </div>
      <div class="bg-surface-inset rounded-lg p-4"><p class="text-sm text-secondary">{description}</p></div>
      <div class="text-center"><a class="button-secondary" href="javascript:history.back()">Go back</a></div>
    </div>
  </OAuthLayout>
}
