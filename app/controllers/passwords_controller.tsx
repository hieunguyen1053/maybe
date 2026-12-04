import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { changePassword } from './concerns/authentication'
import { InputError } from '../models/application_record'
import { form, redirect, render } from './application_controller'
import { Field, Heading, Panel } from '../views/layouts/application'

export const passwordRoutes = new Hono<Environment>()

passwordRoutes.get('/password/edit', (c) => render(c, 'Change password', <>
  <Heading title="Change password"><a class="button-secondary" href="/settings/profile">Back to Settings</a></Heading>
  <Panel><form method="post" action="/password" class="grid max-w-md gap-3">
    <input type="hidden" name="_method" value="patch" />
    <Field name="user[password_challenge]" label="Current password" type="password" autocomplete="current-password" required />
    <Field name="user[password]" label="New password" type="password" autocomplete="new-password" />
    <Field name="user[password_confirmation]" label="Confirm new password" type="password" autocomplete="new-password" />
    <div><button class="button">Update password</button></div>
  </form></Panel>
</>))

passwordRoutes.on(['PUT', 'PATCH', 'POST'], '/password', async (c) => {
  const data = await form(c)
  const password = data['user[password]']
  const confirmation = data['user[password_confirmation]']
  if (typeof confirmation === 'string' && confirmation !== password) throw new InputError('Password confirmation does not match.')
  await changePassword(c.env, c.get('user'), {
    current_password: data['user[password_challenge]'], password,
  })
  return redirect(c, '/', 'Password updated.')
})
