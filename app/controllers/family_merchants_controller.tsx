import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { first, InputError, rows, sql } from '../models/application_record'
import { deleteLabel, saveLabel, type Merchant } from '../models/ledger'
import { form, render, storeFlash, type AppContext } from './application_controller'
import { Field, Heading, Notice, Panel, resourceDeletionConfirm } from '../views/layouts/application'
import { Buttonish, Dialog } from '../components/DS/buttonish'
import { Menu } from '../components/DS/menu'
import { familyMerchantColors } from '../models/category'

export const familyMerchantRoutes = new Hono<Environment>()
const path = '/family_merchants'

function familyMerchantFields(merchant?: Merchant) {
  const color = merchant?.color && /^#[0-9a-f]{6}$/i.test(merchant.color)
    ? merchant.color : familyMerchantColors[Math.floor(Math.random() * familyMerchantColors.length)]
  return <div data-controller="color-avatar" class="space-y-4">
    <div class="mx-auto mb-4 w-fit">
      <span data-color-avatar-target="avatar" class="flex h-8 w-8 items-center justify-center rounded-full border text-sm font-medium"
        style={`background-color:color-mix(in srgb, ${color} 5%, white);border-color:color-mix(in srgb, ${color} 10%, white);color:${color}`}>
        {merchant?.name ? Array.from(merchant.name)[0]?.toUpperCase() : '?'}
      </span>
    </div>
    <div class="flex items-center justify-center gap-2">
      {familyMerchantColors.map((preset) => <label class="relative">
        <input type="radio" name="family_merchant[color]" value={preset} checked={color === preset} class="peer sr-only"
          data-action="change->color-avatar#handleColorChange" />
        <span class="h-6 w-6 cursor-pointer rounded-full peer-checked:ring-2 peer-checked:ring-offset-2 peer-checked:ring-blue-500"
          style={`background-color:${preset}`} />
      </label>)}
    </div>
    <div class="relative flex items-center rounded-lg border border-secondary text-subdued">
      <Field label="Name" name="family_merchant[name]" value={merchant?.name ?? ''} placeholder="Merchant name" autofocus required data-color-avatar-target="name" />
    </div>
  </div>
}

function familyMerchantRow(merchant: Merchant) {
  const color = merchant.color ?? '#6471eb'
  return <div class="flex items-center justify-between bg-container p-4">
    <div class="flex w-full items-center gap-2.5">
      {merchant.logo_url
        ? <div class="flex h-8 w-8 items-center justify-center rounded-full"><img src={merchant.logo_url} alt="" class="h-8 w-8 rounded-full" /></div>
        : <span data-color-avatar-target="avatar" class="flex h-8 w-8 items-center justify-center rounded-full"
          style={`background-color:color-mix(in srgb, ${color} 5%, white);border-color:color-mix(in srgb, ${color} 10%, white);color:${color}`}>
          {Array.from(merchant.name)[0]?.toUpperCase() ?? '?'}
        </span>}
      <p class="truncate text-sm text-primary">{merchant.name}</p>
    </div>
    <div class="justify-self-end"><Menu label={`Actions for ${merchant.name}`} items={[
      { text: 'Edit', href: `${path}/${merchant.id}/edit`, icon: 'pencil', frame: 'modal' },
      { text: 'Delete', href: `${path}/${merchant.id}`, icon: 'trash-2', method: 'delete', confirm: resourceDeletionConfirm(merchant.name) },
    ]} /></div>
  </div>
}

function validationPage(c: AppContext, fields: Record<string, string | string[]>, message: string, merchant?: Merchant) {
  const submitted = fields['family_merchant[name]']
  const name = Array.isArray(submitted) ? submitted.at(-1) : submitted
  const draft: Merchant = { id: merchant?.id ?? '', name: name ?? merchant?.name ?? '', type: 'FamilyMerchant' }
  const title = merchant ? 'Edit merchant' : 'New merchant'
  return render(c, title, <Dialog title={title}>
    <form method="post" action={merchant ? `${path}/${merchant.id}` : path} class="space-y-4">
      {merchant && <input type="hidden" name="_method" value="patch" />}
      <Notice error message={message} />
      <FamilyMerchantForm merchant={draft} />
      <section><Buttonish type="submit">{merchant ? 'Update Family merchant' : 'Create Family merchant'}</Buttonish></section>
    </form>
  </Dialog>, 422, { frame: 'modal' })
}

function FamilyMerchantForm({ merchant }: { merchant?: Merchant }) {
  return <section class="space-y-4">{familyMerchantFields(merchant)}</section>
}

async function successResponse(c: AppContext, notice: string) {
  await storeFlash(c, notice)
  if (c.req.header('Accept')?.includes('text/vnd.turbo-stream.html')) {
    return c.html(<turbo-stream action="redirect" target={path}><template></template></turbo-stream>, 200,
      { 'Content-Type': 'text/vnd.turbo-stream.html; charset=UTF-8', Vary: 'Accept' })
  }
  return c.redirect(path, 303)
}

familyMerchantRoutes.get(path, async (c) => {
  const merchants = await rows<Merchant>(c.env.DB, `SELECT * FROM merchants WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1)
    AND type='FamilyMerchant' ORDER BY name`)
  return render(c, 'Merchants', <>
    <Heading title="Merchants"><Buttonish href={path + '/new'} frame="modal" variant="primary">New merchant</Buttonish></Heading>
    <Panel>{merchants.length ? <div class="rounded-xl bg-container-inset space-y-1 p-1">
      <div class="flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-secondary uppercase">
        <span>Merchants</span><span class="text-subdued">·</span><span>{merchants.length}</span>
      </div>
      <div class="rounded-lg bg-container shadow-border-xs"><div class="overflow-hidden rounded-lg">
        {merchants.map((merchant, index) => <>{index > 0 && <hr class="border-divider mx-4" />}{familyMerchantRow(merchant)}</>)}
      </div></div>
    </div> : <div class="flex flex-col items-center justify-center gap-3 py-16 text-center">
      <p class="text-sm text-secondary">No merchants yet.</p>
      <Buttonish href={path + '/new'} frame="modal" icon="plus">New merchant</Buttonish>
    </div>}</Panel>
  </>)
})

familyMerchantRoutes.get(path + '/new', (c) => render(c, 'New merchant', <Dialog title="New merchant">
  <form method="post" action={path} class="space-y-4">
    <FamilyMerchantForm />
    <section><Buttonish type="submit">Create Family merchant</Buttonish></section>
  </form>
</Dialog>, 200, { frame: 'modal' }))

familyMerchantRoutes.post(path, async (c) => {
  const fields = await form(c)
  try { await saveLabel(c.env.DB, 'merchants', fields) }
  catch (error) {
    if (!(error instanceof InputError) || error.status !== 422 || c.req.header('Accept')?.includes('application/json')) throw error
    return validationPage(c, fields, error.message)
  }
  return successResponse(c, 'New merchant created successfully')
})

familyMerchantRoutes.get(path + '/:id/edit', async (c) => {
  const merchant = await first<Merchant>(c.env.DB, `SELECT * FROM merchants WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)
    AND type='FamilyMerchant'`, c.req.param('id') ?? '')
  if (!merchant) return c.notFound()
  const title = 'Edit merchant'
  return render(c, title, <Dialog title={title}>
    <form method="post" action={`${path}/${merchant.id}`} class="space-y-4">
      <input type="hidden" name="_method" value="patch" />
      <FamilyMerchantForm merchant={merchant} />
      <section><Buttonish type="submit">Update Family merchant</Buttonish></section>
    </form>
  </Dialog>, 200, { frame: 'modal' })
})

familyMerchantRoutes.on(['PUT', 'PATCH', 'POST'], path + '/:id', async (c) => {
  const merchant = await first<Merchant>(c.env.DB, `SELECT * FROM merchants WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)
    AND type='FamilyMerchant'`, c.req.param('id') ?? '')
  if (!merchant) return c.notFound()
  const fields = await form(c)
  try { await saveLabel(c.env.DB, 'merchants', fields, merchant.id) }
  catch (error) {
    if (!(error instanceof InputError) || error.status !== 422 || c.req.header('Accept')?.includes('application/json')) throw error
    return validationPage(c, fields, error.message, merchant)
  }
  return successResponse(c, 'Merchant updated successfully')
})

familyMerchantRoutes.delete(path + '/:id', async (c) => {
  const merchant = await first<Merchant>(c.env.DB, `SELECT * FROM merchants WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)
    AND type='FamilyMerchant'`, c.req.param('id') ?? '')
  if (!merchant) return c.notFound()
  await deleteLabel(c.env.DB, 'merchants', merchant.id)
  await storeFlash(c, 'Merchant deleted successfully')
  return c.redirect(path, 303)
})
