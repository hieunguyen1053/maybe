import type { User } from '../../../config/worker_types'
import { Buttonish } from '../../components/DS/buttonish'
import { countries } from '../../models/countries'
import { Field, Select } from '../layouts/application'
import { UserAvatarField } from '../settings/_user_avatar_field'

export function OnboardingSetup({user,family,hasPhoto}: {
  user:User;family:{family_id:string;name:string;country:string};hasPhoto:boolean
}) {
  const owner = user.role==='owner'
  const [firstName,...lastName] = user.name.split(/\s+/)
  return <div class="grow max-w-lg w-full mx-auto bg-surface flex flex-col justify-center md:py-0 py-6 px-4 md:px-0">
    <div class="space-y-1 mb-6 text-center">
      <h1 class="text-2xl font-medium">Let's set up your account</h1>
      <p class="text-secondary text-sm">First things first, let's get your profile set up.</p>
    </div>
    <form method="post" action={`/users/${user.id}`} enctype="multipart/form-data" data-turbo="false"
      data-controller="onboarding-avatar" data-action="submit->onboarding-avatar#prepare">
      <input type="hidden" name="_method" value="patch" />
      <input type="hidden" name="user[redirect_to]" value={owner?'onboarding_preferences':'home'} />
      {!owner&&!user.onboarded_at&&<input type="hidden" name="user[onboarded_at]" value="1" />}
      <UserAvatarField id={user.id} attached={hasPhoto} />
      <p class="text-sm text-destructive mb-3" role="status" data-onboarding-avatar-target="status"></p>
      <div class="grid md:grid-cols-2 gap-4 mb-4">
        <Field name="user[first_name]" label="First name" placeholder="First name" autocomplete="given-name" value={user.first_name??firstName} required />
        <Field name="user[last_name]" label="Last name" placeholder="Last name" autocomplete="family-name" value={user.last_name??lastName.join(' ')} required />
      </div>
      {owner&&<div class="space-y-4 mb-4">
        <input type="hidden" name="user[family_attributes][id]" value={family.family_id} />
        <Field name="user[family_attributes][name]" label="Household name" placeholder="Household name" value={family.name} />
        <Select name="user[family_attributes][country]" label="Country" selected={family.country} options={countries} required />
      </div>}
      <Buttonish type="submit" classes="w-full justify-center">Continue</Buttonish>
    </form>
  </div>
}
