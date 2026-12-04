import { Hono } from 'hono'
import type { Environment } from '../../config/worker_types'
import { first, InputError, rows, sql, touchLedger } from '../models/application_record'
import { backPath, form, redirectWithFlash, render } from './application_controller'
import { deleteLabel, saveLabel, type Tag } from '../models/ledger'
import { Field, Heading, itemOptions, Panel, resourceDeletionConfirm, Select } from '../views/layouts/application'
import { Buttonish, Dialog } from '../components/DS/buttonish'
import { Menu, type MenuItem } from '../components/DS/menu'
import { tagColors } from '../models/category'

export const tagRoutes = new Hono<Environment>()
const path = '/tags'

function TagFields({ tag }: { tag?: Tag }) {
  const color = tag?.color ?? tagColors[Math.floor(Math.random() * tagColors.length)]
  return <div data-controller="color-avatar" class="space-y-4">
    <div class="mx-auto w-fit">
      <span data-color-avatar-target="avatar" class="flex h-8 w-8 items-center justify-center rounded-full"
        style={`background-color:color-mix(in srgb, ${color} 5%, white);border-color:color-mix(in srgb, ${color} 10%, white);color:${color}`}>
        {tag?.name ? Array.from(tag.name)[0]?.toUpperCase() : '?'}
      </span>
    </div>
    <div class="flex items-center justify-center gap-2">
      {tagColors.map((preset) => <label class="relative">
        <input type="radio" name="tag[color]" value={preset} checked={color === preset} class="peer sr-only"
          data-action="change->color-avatar#handleColorChange" />
        <span class="h-6 w-6 cursor-pointer rounded-full peer-checked:ring-2 peer-checked:ring-offset-2 peer-checked:ring-blue-500"
          style={`background-color:${preset}`} />
      </label>)}
    </div>
    <div class="relative flex items-center rounded-lg border border-secondary text-subdued">
      <Field label="Name" name="tag[name]" value={tag?.name ?? ''} placeholder="Tag name" autofocus required data-color-avatar-target="name" />
    </div>
  </div>
}

function TagIndexRow({ tag, used }: { tag: Tag; used: boolean }) {
  const deletion: MenuItem = used
    ? { text: 'Delete', href: `${path}/${tag.id}/deletions/new`, icon: 'trash-2', frame: 'modal', destructive: true }
    : { text: 'Delete', href: `${path}/${tag.id}`, icon: 'trash-2', method: 'delete', confirm: resourceDeletionConfirm(tag.name) }
  const color = tag.color ?? '#6172f3'
  return <div id={`tag_${tag.id}`} class="flex items-center justify-between bg-container p-4">
    <div class="flex w-full items-center gap-2.5">
      <span data-color-avatar-target="avatar" class="flex h-8 w-8 items-center justify-center rounded-full"
        style={`background-color:color-mix(in srgb, ${color} 5%, white);border-color:color-mix(in srgb, ${color} 10%, white);color:${color}`}>
        {Array.from(tag.name)[0]?.toUpperCase() ?? '?'}
      </span>
      <p class="truncate text-sm text-primary">{tag.name}</p>
    </div>
    <Menu label={`Actions for ${tag.name}`} items={[
      { text: 'Edit', href: `${path}/${tag.id}/edit`, icon: 'pencil', frame: 'modal' }, deletion,
    ]} />
  </div>
}

tagRoutes.get(path + '/new', (c) => render(c, 'New tag', <Dialog title="New tag">
  <form method="post" action={path} data-turbo-frame="_top" class="space-y-4">
    <TagFields />
    <section><Buttonish type="submit">Create Tag</Buttonish></section>
  </form>
</Dialog>, 200, { frame: 'modal' }))

tagRoutes.get(path + '/:id/edit', async (c) => {
  const tag = await first<Tag>(c.env.DB, 'SELECT * FROM tags WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)', c.req.param('id') ?? '')
  if (!tag) return c.notFound()
  return render(c, 'Edit tag', <Dialog title="Edit tag">
    <form method="post" action={path + '/' + tag.id} data-turbo-frame="_top" class="space-y-4">
      <input type="hidden" name="_method" value="patch" />
      <TagFields tag={tag} />
      <section><Buttonish type="submit">Update Tag</Buttonish></section>
    </form>
  </Dialog>, 200, { frame: 'modal' })
})

tagRoutes.get(path, async (c) => {
  const tags = await rows<Tag & { has_transactions: number }>(c.env.DB, `SELECT t.*,EXISTS(SELECT 1 FROM entry_tags et JOIN entries e ON e.id=et.entry_id
    WHERE et.tag_id=t.id AND e.kind IN ('transaction','transfer')) AS has_transactions FROM tags t
    WHERE t.family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY t.name`)
  return render(c, 'Tags', <>
    <Heading title="Tags"><Menu items={[{ text: 'Delete all', href: path + '/destroy_all', icon: 'trash-2', method: 'delete',
      confirm: resourceDeletionConfirm('all tags', true) }]} />
      <Buttonish href={path + '/new'} frame="modal" variant="primary" icon="plus">New tag</Buttonish></Heading>
    <Panel>{tags.length ? <div class="rounded-xl bg-container-inset space-y-1 p-1">
      <div class="flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-secondary uppercase">
        <p>Tags</p><span class="text-subdued">·</span><p>{tags.length}</p>
      </div>
      <div class="rounded-lg bg-container shadow-border-xs"><div class="overflow-hidden rounded-lg">
        {tags.map((tag, index) => <>{index > 0 && <hr class="border-divider mx-4" />}<TagIndexRow tag={tag} used={Boolean(tag.has_transactions)} /></>)}
      </div></div>
    </div>
      : <div class="flex items-center justify-center py-20">
        <div class="flex max-w-[300px] flex-col items-center text-center">
          <p class="mb-1 text-sm font-medium text-primary">No tags yet</p>
          <Buttonish href={path + '/new'} frame="modal" icon="plus">New tag</Buttonish>
        </div>
      </div>}</Panel>
  </>)
})

tagRoutes.post(path, async (c) => {
  const data = await form(c)
  try { await saveLabel(c.env.DB, 'tags', data) }
  catch (error) {
    if (!(error instanceof InputError) || error.status !== 422 || c.req.header('Accept')?.includes('application/json')) throw error
    return redirectWithFlash(c, path, 'Error creating tag: ' + error.message, 'alert')
  }
  return redirectWithFlash(c, path, 'Tag created')
})

tagRoutes.on(['PUT', 'PATCH', 'POST'], path + '/:id', async (c) => {
  await saveLabel(c.env.DB, 'tags', await form(c), c.req.param('id'))
  return redirectWithFlash(c, path, 'Tag updated')
})

tagRoutes.delete(path + '/destroy_all', async (c) => {
  await c.env.DB.batch([sql(c.env.DB, 'DELETE FROM tags WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1)'), touchLedger(c.env.DB)])
  return redirectWithFlash(c, backPath(c, path), 'All tags deleted')
})

tagRoutes.delete(path + '/:id', async (c) => {
  const id = c.req.param('id') ?? ''
  if (!await first(c.env.DB, 'SELECT id FROM tags WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)', id)) return c.notFound()
  await deleteLabel(c.env.DB, 'tags', id)
  return redirectWithFlash(c, path, 'Tag deleted')
})

tagRoutes.get(path + '/:id/deletions/new', async (c) => {
  const id = c.req.param('id') ?? ''
  const tag = await first<Pick<Tag, 'id' | 'name'>>(c.env.DB, 'SELECT id,name FROM tags WHERE id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1)', id)
  if (!tag) return c.notFound()
  const replacements = await rows<Pick<Tag, 'id' | 'name'>>(c.env.DB, 'SELECT id,name FROM tags WHERE id!=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY name', tag.id)
  const unassignedText=`Delete "${tag.name}"`
  const reassignedText=`Delete "${tag.name}" and assign new tag`
  return render(c, 'Delete tag', <Dialog title="Delete tag?">
    <p class="mb-4 text-sm text-secondary">Choose a tag to reassign existing transactions to, or leave them without this tag.</p>
    <form method="post" action={`${path}/${tag.id}/deletions`} data-turbo="false" data-controller="deletion"
      data-deletion-submit-text-when-not-replacing-value={unassignedText} data-deletion-submit-text-when-replacing-value={reassignedText} class="space-y-3">
      <Select name="replacement_tag_id" label="Tag" placeholder="Select tag" options={itemOptions(replacements)}
        data-deletion-target="replacementField" data-action="deletion#chooseSubmitButton" />
      <button type="submit" data-deletion-target="destructiveSubmitButton"
        class="w-full rounded-lg border border-destructive px-3 py-2 text-sm font-medium text-red-600">{unassignedText}</button>
      <button type="submit" data-deletion-target="safeSubmitButton" hidden
        class="w-full rounded-lg border border-secondary bg-container px-3 py-2 text-center text-sm font-medium hover:bg-container-hover">Delete and reassign</button>
    </form>
  </Dialog>, 200, { frame: 'modal' })
})

tagRoutes.post(path + '/:id/deletions', async (c) => {
  const id = c.req.param('id') ?? ''
  const data = await form(c)
  const replacement = typeof data.replacement_tag_id === 'string' && data.replacement_tag_id ? data.replacement_tag_id : null
  if (replacement === id) throw new InputError('Choose a different replacement item.')
  const familyId = 'family_id=(SELECT family_id FROM family_preferences WHERE id=1)'
  if (!await first(c.env.DB, `SELECT id FROM tags WHERE id=? AND ${familyId}`, id)) return c.notFound()
  if (replacement && !await first(c.env.DB, `SELECT id FROM tags WHERE id=? AND ${familyId}`, replacement))
    throw new InputError('Replacement item not found.', 404)
  await c.env.DB.batch([
    ...(replacement ? [sql(c.env.DB, `UPDATE entry_tags SET tag_id=? WHERE tag_id=? AND entry_id IN
      (SELECT e.id FROM entries e JOIN accounts a ON a.id=e.account_id WHERE a.family_id=(SELECT family_id FROM family_preferences WHERE id=1))`, replacement, id)] : []),
    sql(c.env.DB, `DELETE FROM tags WHERE id=? AND ${familyId}`, id), touchLedger(c.env.DB),
  ])
  return redirectWithFlash(c, backPath(c, path), 'Tag deleted')
})
