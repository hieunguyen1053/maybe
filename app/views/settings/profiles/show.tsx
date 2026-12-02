import type { User } from '../../../../config/worker_types'
import { Buttonish, Icon, TurboFrame } from '../../../components/DS/buttonish'
import { Field, PostButton, resourceDeletionConfirm } from '../../layouts/application'
import { SettingsSection } from '../_section'

export type Household = { family_id:string; name:string }
export type Member = { id:string; name:string; role:User['role'] }

export function ProfileShow({user,family,members}:{user:User;family:Household;members:Member[]}) {
  const owner = user.role==='owner'
  const action = '/users/'+user.id
  const [legacyFirst,...legacyLast] = user.name.split(/\s+/)
  return <>
    <h1 class="text-primary text-3xl md:text-xl font-medium">Account</h1>
    <SettingsSection title="Profile" subtitle="Customize how you appear on iFinance">
      <div class="space-y-4">
        <div class="flex flex-wrap items-start gap-4">
          <img class="h-16 w-16 rounded-full object-cover" src={`/settings/avatar/${user.id}`} width="64" height="64" alt="Profile photo" />
          <form class="grid gap-3" data-controller="avatar-upload" data-action="submit->avatar-upload#upload">
            <Field label="Choose photo" name="avatar" type="file" accept="image/jpeg,image/png,image/webp" required />
            <div><button class="button-secondary">Upload photo</button></div>
            <p class="text-sm text-secondary" data-avatar-upload-target="status" role="status"></p>
          </form>
          <PostButton action="/settings/avatar/delete" danger>Remove photo</PostButton>
        </div>
        <form method="post" action={action} class="space-y-4">
          <input type="hidden" name="_method" value="patch" />
          <Field name="user[email]" label="Email" type="email" autocomplete="email" value={user.email} required />
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Field name="user[first_name]" label="First Name" autocomplete="given-name" value={user.first_name??legacyFirst} />
            <Field name="user[last_name]" label="Last Name" autocomplete="family-name" value={user.last_name??legacyLast.join(' ')} />
          </div>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <Buttonish href="/password/edit" variant="ghost">Change password</Buttonish>
            <Buttonish type="submit" classes="md:w-auto w-full justify-center">Save</Buttonish>
          </div>
        </form>
      </div>
    </SettingsSection>
    <SettingsSection title="Household">
      <div class="space-y-4">
        <form method="post" action={action} data-controller="auto-submit-form">
          <input type="hidden" name="_method" value="patch" />
          <input type="hidden" name="user[redirect_to]" value="profile" />
          <input type="hidden" name="user[family_attributes][id]" value={family.family_id} />
          <Field name="user[family_attributes][name]" label="Household name" value={family.name} disabled={!owner}
            data-auto-submit-form-target={owner?'auto':undefined} />
        </form>
        <div class="bg-container-inset rounded-xl p-1">
          <div class="px-4 py-2"><p class="uppercase text-xs text-secondary font-medium">{family.name} · {members.length}</p></div>
          {members.map((member)=><div class="flex gap-2 mt-2 items-center bg-container p-4 shadow-border-xs rounded-lg">
            <img class="w-9 h-9 shrink-0 rounded-full object-cover" width="36" height="36" src={`/settings/avatar/${member.id}`} alt="" />
            <p class="text-primary font-medium text-sm">{member.name}</p>
            <span class="rounded-md bg-surface px-1.5 py-0.5 uppercase text-secondary font-medium text-xs">{member.role}</span>
            {owner&&member.id!==user.id&&<a href={`/settings/profile?user_id=${encodeURIComponent(member.id)}`} data-turbo-method="delete"
              data-turbo-confirm={resourceDeletionConfirm(member.name,true)} aria-label={`Remove ${member.name}`}
              class="ml-auto shrink-0 p-2 rounded-lg hover:bg-surface-hover"><Icon name="x" size="sm" /></a>}
          </div>)}
          {owner&&<a href="/settings/members" class="flex items-center justify-center gap-2 text-secondary mt-1 hover:bg-container-inset-hover rounded-lg px-4 py-2 text-center">
            <Icon name="plus" />Manage members
          </a>}
        </div>
      </div>
    </SettingsSection>
    {owner&&<SettingsSection title="Data Import/Export">
      <div class="space-y-4">
        <Buttonish href="/family_exports/new" frame="modal" variant="secondary" icon="database" classes="w-full justify-center">Export data</Buttonish>
        <TurboFrame id="family_exports" source="/family_exports" loading="lazy" />
      </div>
    </SettingsSection>}
    <SettingsSection title="Danger Zone">
      <div class="space-y-4">
        {owner&&<div class="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div class="w-full md:w-2/3"><h3 class="font-medium text-primary">Reset account</h3>
            <p class="text-secondary text-sm">Delete the household’s accounts, transactions, categories, merchants, tags, imports, and budgets. Your sign-in stays active.</p></div>
          <a href={action+'/reset'} class="danger rounded-lg border border-destructive px-3 py-2 text-center whitespace-nowrap"
            data-turbo-method="delete" data-turbo-confirm={JSON.stringify({title:'Reset account?',
              body:'This will delete the household’s financial records. This action cannot be undone.',confirmText:'Reset account',variant:'destructive'})}>Reset account</a>
        </div>}
        <div class="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div><h3 class="font-medium text-primary">Delete account</h3>
            <p class="text-secondary text-sm">{owner?'Delete your account and household data after all other members have left.':'Remove your access to this household and revoke your active sessions.'}</p></div>
          <a href={action} class="danger rounded-lg border border-destructive px-3 py-2 text-center whitespace-nowrap"
            data-turbo-method="delete" data-turbo-confirm={owner?JSON.stringify({title:'Delete account?',
              body:'This will permanently delete your sign-in and all data in this household.',confirmText:'Delete account',variant:'destructive'}):resourceDeletionConfirm('your account',true)}>Delete account</a>
        </div>
      </div>
    </SettingsSection>
  </>
}
