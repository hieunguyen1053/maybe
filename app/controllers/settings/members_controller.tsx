import { Hono } from 'hono'
import { createMember, ownerOnly } from '../concerns/authentication'
import { rows } from '../../models/application_record'
import { form, redirect, render } from '../application_controller'
import type { Environment, User } from '../../../config/worker_types'
import { Empty, Field, Heading, Panel, resourceDeletionConfirm } from '../../views/layouts/application'

export const memberRoutes = new Hono<Environment>()

memberRoutes.get('/settings/members', ownerOnly, async (c) => {
  const members = await rows<User>(c.env.DB, `SELECT id,email,name,role,active FROM users WHERE role='member' AND active=1
    AND family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY name`)
  return render(c, 'Members', <>
    <Heading title="Members" />
    <Panel title="Create account"><form method="post" action="/settings/members" class="grid gap-3 sm:grid-cols-2">
      <Field name="name" label="Name" required /><Field name="email" label="Email" type="email" required />
      <Field name="password" label="Password" type="password" autocomplete="new-password" required />
      <button class="button self-end">Create account</button>
    </form></Panel>
    <Panel title="Family members">
      {members.length ? <ul class="divide-y divide-gray-200">{members.map((member) => <li class="py-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div><h3>{member.name}</h3><p class="text-sm text-secondary">{member.email}</p></div>
          <details><summary class="link">Reset password</summary>
            <form method="post" action={`/users/${member.id}/reset`} class="mt-3 grid gap-3">
              <input type="hidden" name="_method" value="delete" />
              <Field name="password" label="New password" type="password" autocomplete="new-password" required />
              <button class="button-secondary">Reset password</button>
            </form>
          </details>
          <a class="rounded-lg px-3 py-2 text-red-600 text-sm border border-secondary"
            href={`/settings/profile?user_id=${encodeURIComponent(member.id)}`} data-turbo-method="delete"
            data-turbo-confirm={resourceDeletionConfirm(member.name, true)}>Remove member</a>
        </div>
      </li>)}</ul> : <Empty>No family members have been added.</Empty>}
    </Panel>
  </>)
})

memberRoutes.post('/settings/members', ownerOnly, async (c) => {
  await createMember(c.env, c.get('user').id, await form(c))
  return redirect(c, '/settings/members', 'Account created.')
})
