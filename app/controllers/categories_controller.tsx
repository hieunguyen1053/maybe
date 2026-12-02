import { Hono } from 'hono'
import { first, InputError, rows, sql, touchLedger } from '../models/application_record'
import { form, redirect, render } from './application_controller'
import { deleteLabel, getEntry, saveLabel, type Category, type Merchant, type Tag } from '../models/ledger'
import type { Environment } from '../../config/worker_types'
import { Field, Heading, itemOptions, Panel, PostButton, resourceDeletionConfirm, Select } from '../views/layouts/application'
import { Buttonish, Dialog, Icon, safeIconName } from '../components/DS/buttonish'
import { Menu, type MenuItem } from '../components/DS/menu'
import { categoryColors, categoryIconCodes, familyMerchantColors } from '../models/category'

export const categoryRoutes = new Hono<Environment>()

categoryRoutes.get('/category/dropdown', async (c) => {
  const transactionId=c.req.query('transaction_id')
  const transaction=transactionId ? await getEntry(c.env.DB,transactionId) : undefined
  if(transaction && transaction.kind!=='transaction') throw new InputError('Transaction not found.',404)
  const categories=await rows<Category>(c.env.DB,'SELECT * FROM categories ORDER BY name')
  const roots=categories.filter((category)=>!category.parent_id)
  const selected=transaction?.category_id ?? c.req.query('category_id')
  const choose=(category:Category)=> transaction ? <form method="post" action={`/transactions/${transaction.id}/category`} data-turbo-frame="_top">
    <input type="hidden" name="entry[entryable_attributes][id]" value={transaction!.id} />
    <input type="hidden" name="entry[entryable_attributes][category_id]" value={category.id} />
    <button class={`flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-sm hover:bg-surface-hover ${selected===category.id?'bg-surface-inset':''}`}>
      {selected===category.id && <span aria-label="Selected">✓</span>}{category.parent_id && <span aria-hidden="true">↳</span>}{category.name}
    </button>
  </form> : <div class="rounded-lg px-2 py-1 text-sm">{category.name}</div>
  return c.html(<turbo-frame id="category_dropdown"><div class="flex flex-col gap-2 p-2" data-controller="list-filter">
    <input type="search" placeholder="Search categories" autocomplete="off" data-list-filter-target="input" data-action="list-filter#filter" class="form-field__input" />
    <div data-list-filter-target="list" class="max-h-64 space-y-1 overflow-y-auto">
      {roots.flatMap((root)=>[<div class="space-y-1" data-filter-name={root.name}>
        {choose(root)}{categories.filter((category)=>category.parent_id===root.id).map((category)=>choose(category))}
      </div>])}
      {!categories.length && <div class="space-y-3 p-4 text-center text-sm text-secondary"><p>No categories yet.</p>
        <PostButton action="/categories/bootstrap">Add default categories</PostButton></div>}
    </div>
    {transaction && <div class="space-y-1 border-t border-secondary pt-2">
      {transaction.category_id && <form method="post" action={`/transactions/${transaction.id}/category`} data-turbo-frame="_top">
        <input type="hidden" name="entry[entryable_attributes][id]" value={transaction.id} />
        <input type="hidden" name="entry[entryable_attributes][category_id]" value="" />
        <button class="flex w-full gap-2 rounded-lg px-2 py-1 text-left text-sm text-secondary hover:bg-surface-hover">− Clear category</button>
      </form>}
      <Buttonish href={`/categories/new?transaction_id=${transaction.id}`} frame="modal" variant="outline">New category</Buttonish>
      <Buttonish href={`/transactions/${transaction.id}/transfer_match/new`} frame="drawer" variant="outline">Match transfer/payment</Buttonish>
      <form method="post" action={`/transactions/${transaction.id}/category`} data-turbo-frame="_top" class="flex items-center gap-2 px-2 py-1 text-sm">
        <input type="hidden" name="entry[entryable_attributes][id]" value={transaction.id} />
        <input type="hidden" name="entry[excluded]" value={String(Number(!transaction.excluded))} />
        <button class="text-left">Mark as {transaction.excluded?'regular':'one-time'} transaction</button>
      </form>
    </div>}
  </div></turbo-frame>)
})

const catalog = [
  { path: '/categories', title: 'Categories', singular:'Category', table: 'categories' },
  { path: '/tags', title: 'Tags', singular:'Tag', table: 'tags' },
  { path: '/family_merchants', title: 'Merchants', singular:'Merchant', table: 'merchants' },
] as const

type CategoryListItem = Category & { has_transactions?: number }

function categoryMenuItems(category: CategoryListItem, path: string): MenuItem[] {
  const deletion: MenuItem = category.has_transactions
    ? { text: 'Delete', href: `${path}/${category.id}/deletions/new`, icon: 'trash-2', frame: 'modal', destructive: true }
    : { text: 'Delete', href: `${path}/${category.id}`, icon: 'trash-2', method: 'delete' }
  return [
    { text: 'Edit', href: `${path}/${category.id}/edit`, icon: 'pencil', frame: 'modal' },
    deletion,
  ]
}

function CategoryIndexRow({ category, path, subcategory = false, hasSubcategories = false }: {
  category: CategoryListItem; path: string; subcategory?: boolean; hasSubcategories?: boolean
}) {
  const spacing = subcategory ? 'pb-4' : hasSubcategories ? 'pt-4' : 'py-4'
  return <div id={`category_${category.id}`} class={`flex items-center justify-between gap-3 px-4 ${spacing} bg-container`}>
    <div class="flex min-w-0 items-center gap-2.5">
      {subcategory && <span style={`color:${category.color}`}><Icon name="corner-down-right" size="sm" color="current" /></span>}
      <span class="flex min-w-0 items-center gap-1 truncate rounded-full border px-1.5 py-1 text-sm font-medium"
        style={`background-color:color-mix(in oklab, ${category.color} 10%, transparent);border-color:color-mix(in oklab, ${category.color} 10%, transparent);color:${category.color}`}>
        <Icon name={safeIconName(category.icon)} size="sm" color="current" />{category.name}
      </span>
    </div>
    <Menu label={`Actions for ${category.name}`} items={categoryMenuItems(category, path)} />
  </div>
}

for (const resource of catalog) {
  categoryRoutes.get(resource.path+'/new',async(c)=>{
    const parents=resource.table==='categories'
      ? await rows<Category>(c.env.DB,"SELECT * FROM categories WHERE parent_id IS NULL AND family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY name")
      : []
    return render(c,'New '+resource.singular,<Dialog title={'New '+resource.singular}>
      <form method="post" action={resource.path+(c.req.query('transaction_id')?'?transaction_id='+encodeURIComponent(c.req.query('transaction_id')!):'')} class="grid gap-3">
        <LabelFields resource={resource.table} parents={parents} hasChildren={false} />
        <Buttonish type="submit">Save</Buttonish>
      </form>
    </Dialog>,200,{frame:'modal'})
  })
  categoryRoutes.get(resource.path+'/:id/edit',async(c)=>{
    const familyScope=resource.table==='merchants'
      ? "family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND type='FamilyMerchant'"
      : "family_id=(SELECT family_id FROM family_preferences WHERE id=1)"
    const [item,parents]=await Promise.all([
      first<Category|Tag|Merchant>(c.env.DB,`SELECT * FROM ${resource.table} WHERE id=? AND ${familyScope}`,c.req.param('id') ?? ''),
      resource.table==='categories'
        ? rows<Category|Tag|Merchant>(c.env.DB,`SELECT * FROM categories WHERE ${familyScope} ORDER BY name`)
        : Promise.resolve([] as (Category|Tag|Merchant)[]),
    ])
    if(!item) return c.notFound()
    const hasChildren=resource.table==='categories' && Boolean(await first(c.env.DB,
      'SELECT id FROM categories WHERE parent_id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1) LIMIT 1',item.id))
    return render(c,'Edit '+item.name,<Dialog title={'Edit '+item.name}>
      <form method="post" action={resource.path+'/'+item.id} class="grid gap-3">
        <LabelFields resource={resource.table} item={item} parents={parents} hasChildren={hasChildren} />
        <Buttonish type="submit">Save changes</Buttonish>
      </form>
    </Dialog>,200,{frame:'modal'})
  })
  categoryRoutes.get(resource.path, async (c) => {
    const query = resource.table === 'categories'
      ? `SELECT c.*,EXISTS(SELECT 1 FROM entries e WHERE e.category_id=c.id AND e.kind IN ('transaction','transfer')) AS has_transactions
        FROM categories c WHERE c.family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY c.name`
      : resource.table === 'tags'
        ? `SELECT t.*,EXISTS(SELECT 1 FROM entry_tags et JOIN entries e ON e.id=et.entry_id
          WHERE et.tag_id=t.id AND e.kind IN ('transaction','transfer')) AS has_transactions FROM tags t
          WHERE t.family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY t.name`
        : "SELECT * FROM merchants WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND type='FamilyMerchant' ORDER BY name"
    const items = await rows<(Category | Tag | Merchant) & { has_transactions?: number }>(c.env.DB, query)
    const categoryItems: CategoryListItem[] = resource.table === 'categories'
      ? items.filter((item): item is CategoryListItem => 'classification' in item)
      : []
    const group = (classification: Category['classification'], title: string) => {
      const members = categoryItems.filter((category) => category.classification === classification)
      if (!members.length) return null
      const roots = members.filter((category) => !category.parent_id)
      return <div class="rounded-xl bg-container-inset space-y-1 p-1">
        <div class="flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-secondary uppercase">
          <span>{title}</span><span class="text-subdued">·</span><span>{members.length}</span>
        </div>
        <div class="shadow-border-xs rounded-lg bg-container overflow-hidden">
          {roots.map((root, index) => {
            const subcategories = members.filter((category) => category.parent_id === root.id)
            return <>
              <CategoryIndexRow category={root} path={resource.path} hasSubcategories={subcategories.length > 0} />
              {subcategories.map((category) => <CategoryIndexRow category={category} path={resource.path} subcategory />)}
              {index < roots.length - 1 && <div class="mx-4 border-t border-tertiary" />}
            </>
          })}
        </div>
      </div>
    }
    return render(c, resource.title, <>
      <Heading title={resource.title}>
        {(resource.table==='categories' || resource.table==='tags') && <Menu items={[{ text: 'Delete all', href: `${resource.path}/destroy_all`,
          icon: 'trash-2', method: 'delete', confirm: resourceDeletionConfirm(`all ${resource.title.toLowerCase()}`, true) }]} />}
        <Buttonish href={`${resource.path}/new`} frame="modal" variant="primary" icon="plus">New {resource.singular.toLowerCase()}</Buttonish>
      </Heading>
      <Panel>{items.length ? resource.table === 'categories'
        ? <div class="space-y-4">{group('income', 'Income categories')}{group('expense', 'Expense categories')}</div>
        : resource.table === 'merchants'
          ? <div class="rounded-xl bg-container-inset space-y-1 p-1">
              <div class="flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-secondary uppercase">
                <span>Merchants</span><span class="text-subdued">·</span><span>{items.length}</span>
              </div>
              <div class="overflow-hidden rounded-lg bg-container shadow-border-xs">
                {items.map((item) => <FamilyMerchantRow merchant={item as Merchant} path={resource.path} />)}
              </div>
            </div>
        : <ul class="divide-y divide-gray-200">
        {items.map((item) => {
          const replacementFlow = resource.table === 'tags' && Boolean(item.has_transactions)
          const deleteItem: MenuItem = replacementFlow
            ? { text: 'Delete', href: `${resource.path}/${item.id}/deletions/new`, icon: 'trash-2', frame: 'modal', destructive: true }
            : { text: 'Delete', href: `${resource.path}/${item.id}`, icon: 'trash-2', method: 'delete',
              confirm: resourceDeletionConfirm(item.name) }
          return <li class="flex items-center justify-between gap-3 py-3">
          <div class="flex min-w-0 items-center gap-2 text-sm font-medium">
            {'color' in item && <span class="h-3 w-3 rounded-full" style={'background-color:'+(item.color ?? '#6172f3')} />}{item.name}
          </div>
          <Menu label={`Actions for ${item.name}`} items={[
            { text: 'Edit', href: `${resource.path}/${item.id}/edit`, icon: 'pencil', frame: 'modal' }, deleteItem,
          ]} />
        </li>
        })}</ul> : <div class="flex flex-col items-center justify-center gap-3 py-16 text-center">
          {resource.table==='categories' ? <><p class="text-sm text-secondary">No categories yet.</p>
            <div class="flex flex-wrap items-center justify-center gap-2"><PostButton action="/categories/bootstrap">Add default categories</PostButton>
              <Buttonish href="/categories/new" frame="modal" variant="outline" icon="plus">New category</Buttonish></div></> :
            <><p class="text-sm text-secondary">No {resource.title.toLowerCase()} yet.</p>
              <Buttonish href={`${resource.path}/new`} frame="modal" icon="plus">New {resource.singular.toLowerCase()}</Buttonish></>}
        </div>}</Panel>
    </>)
  })
  categoryRoutes.post(resource.path, async (c) => {
    const data=await form(c)
    const id=await saveLabel(c.env.DB, resource.table, data)
    const transactionId=typeof data.transaction_id==='string'?data.transaction_id:c.req.query('transaction_id')
    if(resource.table==='categories' && transactionId) {
      const entry=await first<{id:string;kind:string}>(c.env.DB,'SELECT id,kind FROM entries WHERE id=?',transactionId)
      if(!entry || entry.kind!=='transaction') throw new InputError('Transaction not found.',404)
      await c.env.DB.batch([
        sql(c.env.DB,'UPDATE entries SET category_id=?,category_locked=1,updated_at=? WHERE id=?',id,new Date().toISOString(),entry.id),
        touchLedger(c.env.DB),
      ])
      return redirect(c,'/transactions/'+entry.id)
    }
    return redirect(c, resource.path)
  })
  categoryRoutes.on(['PUT','PATCH','POST'], resource.path + '/:id', async (c) => {
    await saveLabel(c.env.DB, resource.table, await form(c), c.req.param('id'))
    return redirect(c, resource.path)
  })
  categoryRoutes.delete(resource.path+'/:id',async(c)=>{
    const familyScope=resource.table==='merchants'
      ? "family_id=(SELECT family_id FROM family_preferences WHERE id=1) AND type='FamilyMerchant'"
      : "family_id=(SELECT family_id FROM family_preferences WHERE id=1)"
    const id=c.req.param('id') ?? ''
    if(!await first(c.env.DB,`SELECT id FROM ${resource.table} WHERE id=? AND ${familyScope}`,id)) return c.notFound()
    await deleteLabel(c.env.DB,resource.table,id)
    return redirect(c,resource.path,`${resource.singular} deleted`)
  })
}

for (const resource of [{path:'/categories',table:'categories' as const},{path:'/tags',table:'tags' as const}]) {
  categoryRoutes.get(`${resource.path}/:id/deletions/new`,async(c)=>{
    const familyId="family_id=(SELECT family_id FROM family_preferences WHERE id=1)"
    const item=await first<{id:string;name:string}>(c.env.DB,`SELECT id,name FROM ${resource.table} WHERE id=? AND ${familyId}`,c.req.param('id'))
    if(!item) return c.notFound()
    const replacements=await rows<{id:string;name:string}>(c.env.DB,`SELECT id,name FROM ${resource.table} WHERE id!=? AND ${familyId} ORDER BY name`,item.id)
    const noun=resource.table==='categories'?'category':'tag'
    const field=resource.table==='categories'?'replacement_category_id':'replacement_tag_id'
    return render(c,`Delete ${noun}`,<Dialog title={`Delete ${noun}?`}>
      <p class="text-sm text-secondary mb-4">Choose an item to reassign existing transactions to, or leave them ${resource.table==='categories'?'uncategorized':'without this tag'}.</p>
      <form method="post" action={`${resource.path}/${item.id}/deletions`} class="space-y-3">
        <Select name={field} label={`Replacement ${noun}`} placeholder="Leave unassigned" options={itemOptions(replacements)} />
        <Buttonish type="submit" classes="w-full justify-center">Delete {noun}</Buttonish>
      </form>
    </Dialog>,200,{frame:'modal'})
  })
  categoryRoutes.post(`${resource.path}/:id/deletions`,async(c)=>{
    const id=c.req.param('id'),data=await form(c)
    const replacementName=resource.table==='categories'?'replacement_category_id':'replacement_tag_id'
    const replacement=typeof data[replacementName]==='string' && data[replacementName] ? data[replacementName] as string : null
    if(replacement===id) throw new InputError('Choose a different replacement item.')
    const familyId="family_id=(SELECT family_id FROM family_preferences WHERE id=1)"
    if(!await first(c.env.DB,`SELECT id FROM ${resource.table} WHERE id=? AND ${familyId}`,id)) return c.notFound()
    if(replacement && !await first(c.env.DB,`SELECT id FROM ${resource.table} WHERE id=? AND ${familyId}`,replacement)) throw new InputError('Replacement item not found.',404)
    if(resource.table==='categories') {
      await c.env.DB.batch([
        sql(c.env.DB,'UPDATE entries SET category_id=? WHERE category_id=? AND account_id IN (SELECT id FROM accounts WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1))',replacement,id),
        sql(c.env.DB,`DELETE FROM categories WHERE id=? AND ${familyId}`,id),touchLedger(c.env.DB),
      ])
    } else {
      await c.env.DB.batch([
        ...(replacement?[sql(c.env.DB,`INSERT OR IGNORE INTO entry_tags(entry_id,tag_id) SELECT et.entry_id,? FROM entry_tags et
          JOIN entries e ON e.id=et.entry_id JOIN accounts a ON a.id=e.account_id WHERE et.tag_id=? AND a.family_id=(SELECT family_id FROM family_preferences WHERE id=1)`,replacement,id)]:[]),
        sql(c.env.DB,`DELETE FROM tags WHERE id=? AND ${familyId}`,id),touchLedger(c.env.DB),
      ])
    }
    return redirect(c,resource.path,`${nounLabel(resource.table)} deleted`)
  })
  categoryRoutes.delete(`${resource.path}/destroy_all`,async(c)=>{
    await c.env.DB.batch([sql(c.env.DB,`DELETE FROM ${resource.table} WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1)`),touchLedger(c.env.DB)])
    return redirect(c,resource.path,`All ${resource.table} deleted`)
  })
}

function nounLabel(table:'categories'|'tags') { return table==='categories'?'Category':'Tag' }

categoryRoutes.post('/categories/bootstrap',async(c)=>{
  const defaults=[
    ['Income','#e99537','circle-dollar-sign','income'],['Loan Payments','#6471eb','credit-card','expense'],['Fees','#6471eb','credit-card','expense'],
    ['Entertainment','#df4e92','drama','expense'],['Food & Drink','#eb5429','utensils','expense'],['Shopping','#e99537','shopping-cart','expense'],
    ['Home Improvement','#6471eb','house','expense'],['Healthcare','#4da568','pill','expense'],['Personal Care','#4da568','pill','expense'],
    ['Services','#4da568','briefcase','expense'],['Gifts & Donations','#61c9ea','hand-helping','expense'],['Transportation','#df4e92','bus','expense'],
    ['Travel','#df4e92','plane','expense'],['Rent & Utilities','#db5a54','lightbulb','expense'],
  ] as const
  const now=new Date().toISOString()
  await c.env.DB.batch([...defaults.map(([name,color,icon,classification])=>sql(c.env.DB,
    'INSERT INTO categories(id,name,classification,color,icon,created_at,updated_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(name,classification) DO NOTHING',
    crypto.randomUUID(),name,classification,color,icon,now,now)),touchLedger(c.env.DB)])
  return redirect(c,'/categories','Default categories added')
})

function LabelFields({ resource, item, parents, hasChildren = false }: {
  resource: 'categories' | 'tags' | 'merchants'; item?: Tag | Category | Merchant; parents: (Tag | Category | Merchant)[]; hasChildren?: boolean
}) {
  const category = item && 'classification' in item ? item : undefined
  const defaultColor = resource==='categories' ? '#6172f3' : resource==='tags' ? '#e99537' : '#6471eb'
  if (resource === 'categories') return <CategoryFields category={category} parents={parents} hasChildren={hasChildren} />
  if (resource === 'merchants') return <FamilyMerchantFields merchant={item && 'type' in item ? item : undefined} />
  return <>
    <Field label="Name" name="name" value={item?.name} required />
    <Field label="Color" name="color" type="color" value={item && 'color' in item ? item.color ?? defaultColor : defaultColor} />
  </>
}

function FamilyMerchantFields({ merchant }: { merchant?: Merchant }) {
  const storedColor = merchant?.color
  const color = typeof storedColor === 'string' && /^#[0-9a-f]{6}$/i.test(storedColor)
    ? storedColor : familyMerchantColors[Math.floor(Math.random() * familyMerchantColors.length)]
  const name = merchant?.name ?? ''
  return <div data-controller="color-avatar" class="space-y-4">
    <div class="mx-auto mb-4 w-fit">
      <span data-color-avatar-target="avatar" class="flex h-8 w-8 items-center justify-center rounded-full border text-sm font-medium"
        style={`background-color:color-mix(in srgb, ${color} 5%, white);border-color:color-mix(in srgb, ${color} 10%, white);color:${color}`}>
        {name.trim().charAt(0).toLocaleUpperCase() || '?'}
      </span>
    </div>
    <div class="flex items-center justify-center gap-2">
      {familyMerchantColors.map((preset) => <label class="relative">
        <input type="radio" name="color" value={preset} checked={color === preset} class="peer sr-only"
          data-action="change->color-avatar#handleColorChange" />
        <span class="h-6 w-6 cursor-pointer rounded-full peer-checked:ring-2 peer-checked:ring-offset-2 peer-checked:ring-blue-500"
          style={`background-color:${preset}`} />
      </label>)}
    </div>
    <div class="relative flex items-center rounded-lg border border-secondary text-subdued">
      <Field label="Name" name="name" value={name} placeholder="Merchant name" required data-color-avatar-target="name" />
    </div>
  </div>
}

function FamilyMerchantRow({ merchant, path }: { merchant: Merchant; path: string }) {
  const color=merchant.color ?? '#6471eb'
  return <div class="flex items-center justify-between gap-3 border-b border-tertiary bg-container p-4 last:border-b-0">
    <div class="flex min-w-0 items-center gap-2.5">
      {merchant.logo_url
        ? <img src={merchant.logo_url} alt="" class="h-8 w-8 rounded-full object-cover" />
        : <span class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-sm font-medium"
          style={`background-color:color-mix(in srgb, ${color} 5%, white);border-color:color-mix(in srgb, ${color} 10%, white);color:${color}`}>
          {merchant.name.trim().charAt(0).toLocaleUpperCase() || '?'}
        </span>}
      <p class="truncate text-sm text-primary">{merchant.name}</p>
    </div>
    <Menu label={`Actions for ${merchant.name}`} items={[
      { text: 'Edit', href: `${path}/${merchant.id}/edit`, icon: 'pencil', frame: 'modal' },
      { text: 'Delete', href: `${path}/${merchant.id}`, icon: 'trash-2', method: 'delete', confirm: resourceDeletionConfirm(merchant.name) },
    ]} />
  </div>
}

function CategoryFields({ category, parents, hasChildren }: { category?: Category; parents: (Tag | Category | Merchant)[]; hasChildren: boolean }) {
  const color = category?.color ?? categoryColors[Math.floor(Math.random() * categoryColors.length)]
  const presetColor = (categoryColors as readonly string[]).includes(color)
  const parentCategories = parents.filter((parent): parent is Category => 'classification' in parent && !parent.parent_id && parent.id !== category?.id)
  return <div data-controller="category" data-category-preset-colors-value={JSON.stringify(categoryColors)} class="space-y-4">
    <div class="space-y-4">
      <div class="relative mx-auto w-fit">
        <span data-category-target="avatar" class="flex h-14 w-14 items-center justify-center rounded-full"
          style={`background-color:color-mix(in oklab, ${color} 10%, transparent);color:${color}`}>
          <Icon name={safeIconName(category?.icon ?? 'shapes')} size="xl" color="current" />
        </span>
        <details data-category-target="details" data-action="mousedown->category#handleOutsideClick"
          class="absolute -bottom-2 -right-2">
          <summary class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-2 border-subdued bg-surface-inset text-secondary hover:bg-surface-inset-hover">
            <Icon name="pencil" size="sm" />
          </summary>
          <div data-category-target="popup" class="fixed right-0 z-50 mx-2 mt-2 h-fit rounded-2xl border border-alpha-black-25 bg-container p-4 shadow-xs sm:right-auto sm:ml-8 sm:mr-0">
            <div data-category-target="selection" style={category?.parent_id ? 'display:none' : undefined} class="mb-4 flex flex-col gap-2">
              <div data-category-target="pickerSection" />
              <h4 class="text-sm text-gray-500">Color</h4>
              <div data-category-target="colorsSection" class="flex flex-wrap items-center gap-2 md:flex-nowrap">
                {categoryColors.map((preset) => <label class="relative">
                  <input type="radio" name="color" value={preset} checked={color === preset} class="peer sr-only"
                    data-action="change->category#handleColorChange" />
                  <span class="h-6 w-6 cursor-pointer rounded-full peer-checked:ring-2 peer-checked:ring-offset-2 peer-checked:ring-gray-500" style={`background-color:${preset}`} />
                </label>)}
                <label class="relative">
                  <input type="radio" name="color" value="custom-color" checked={!presetColor} class="peer sr-only"
                    data-category-target="colorPickerRadioBtn" />
                  <span data-category-target="pickerBtn" class="block h-6 w-6 cursor-pointer rounded-full peer-checked:ring-2 peer-checked:ring-offset-2 peer-checked:ring-blue-500"
                    style="background:conic-gradient(red,orange,yellow,lime,green,teal,cyan,blue,indigo,purple,magenta,pink,red)" />
                </label>
              </div>
              <div data-category-target="paletteSection" class="hidden flex-col gap-2">
                <div class="flex w-full items-center gap-2">
                  <div data-category-target="colorPreview" class="h-6 w-6 cursor-pointer rounded-full" style={`background-color:${color}`} />
                  <input data-category-target="colorInput" type="text" name="color" value={color} required maxLength={7} pattern="^#[0-9a-fA-F]{6}$"
                    aria-label="Category color" class="w-full rounded-lg border border-secondary bg-container px-3 py-2 text-sm" />
                  <button type="button" data-action="category#toggleSections" class="text-secondary" aria-label="Choose a color from the palette">
                    <Icon name="palette" size="lg" />
                  </button>
                </div>
                <div data-category-target="validationMessage" class="hidden flex items-center gap-1 self-start text-xs text-destructive">
                  <span>Poor contrast, choose darker color or</span>
                  <button type="button" data-action="category#autoAdjust" class="cursor-pointer underline">auto-adjust.</button>
                </div>
              </div>
            </div>
            <div class="flex w-auto flex-col flex-wrap justify-center gap-2 md:w-87">
              <h4 class="text-sm text-secondary">Icon</h4>
              <div class="flex flex-wrap gap-0.5">
                {categoryIconCodes.map((icon) => <label class="relative">
                  <input type="radio" name="icon" value={icon} checked={category?.icon === icon} class="peer sr-only"
                    data-action="change->category#handleIconChange change->category#handleIconColorChange" data-category-target="icon" />
                  <span class="m-0.5 flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-transparent text-secondary hover:bg-container-inset-hover peer-checked:border-secondary peer-checked:bg-container-inset">
                    <Icon name={safeIconName(icon)} size="sm" color="current" />
                  </span>
                </label>)}
              </div>
            </div>
          </div>
        </details>
      </div>
      <Select label="Classification" name="classification" selected={category?.classification ?? 'expense'}
        options={[{ value: 'income', label: 'Income' }, { value: 'expense', label: 'Expense' }]} />
      <Field label="Name" name="name" value={category?.name} placeholder="Category name" required />
      {!hasChildren && <Select label="Parent category (optional)" name="parent_id" placeholder="(unassigned)"
        options={itemOptions(parentCategories)} selected={category?.parent_id} data-action="change->category#handleParentChange" />}
    </div>
  </div>
}

