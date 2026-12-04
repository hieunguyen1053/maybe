import type { User } from '../../../../config/worker_types'
import { Buttonish, Icon } from '../../../components/DS/buttonish'
import { SettingsSection } from '../_section'

export function SecurityShow({user}:{user:User}) {
  const confirm=JSON.stringify({
    title:'Are you sure you want to disable two-factor authentication? This will make your account less secure.',
    body:'Are you sure you want to disable two-factor authentication? This will make your account less secure.',
    confirmText:'Disable 2FA',variant:'outline-destructive',
  })
  return <>
    <h1 class="text-primary text-3xl md:text-xl font-medium">Security</h1>
    <SettingsSection title="Two-Factor Authentication"
      subtitle="Add an extra layer of security to your account by requiring a code from your authenticator app when signing in">
      <div class="space-y-4">
        <div class="p-3 shadow-border-xs bg-container rounded-lg md:flex md:justify-between md:items-center">
          <div class="flex items-center gap-3">
            <div class="w-9 h-9 rounded-full bg-gray-25 theme-dark:bg-gray-700 flex justify-center items-center"><Icon name="shield-check" /></div>
            <div class="text-sm space-y-1">
              {user.otp_required
                ? <><p class="text-primary">Two-factor authentication is <span class="font-medium text-green-600 theme-dark:text-green-400">enabled</span></p>
                    <p class="text-secondary">Your account is protected with an additional layer of security.</p></>
                : <><p class="text-primary">Two-factor authentication is <span class="font-medium text-red-600 theme-dark:text-red-400">disabled</span></p>
                    <p class="text-secondary">Enable 2FA to add an extra layer of security to your account.</p></>}
            </div>
          </div>
          <div class="mt-4 md:mt-0">
            {user.otp_required
              ? <a href="/mfa/disable" data-turbo-method="delete" data-turbo-confirm={confirm}
                  class="button-secondary">Disable 2FA</a>
              : <Buttonish href="/mfa/new" variant="primary">Enable 2FA</Buttonish>}
          </div>
        </div>
      </div>
    </SettingsSection>
  </>
}
