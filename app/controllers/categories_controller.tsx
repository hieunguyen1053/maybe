import { Hono } from 'hono'
import { first, InputError, rows, sql, touchLedger } from '../models/application_record'
import { backPath, form, redirectWithFlash, render, storeFlash, type AppContext } from './application_controller'
import { deleteLabel, saveLabel, transactionDetail, type Category } from '../models/ledger'
import type { Environment } from '../../config/worker_types'
import { Field, Heading, itemOptions, Notice, Panel, PostButton, resourceDeletionConfirm, Select } from '../views/layouts/application'
import { Buttonish, Dialog, Icon, safeIconName } from '../components/DS/buttonish'
import { Menu, type MenuItem } from '../components/DS/menu'
import { categoryColors, categoryIconCodes } from '../models/category'
import { categoryDropdownId, transactionCategoryEditable } from '../views/transactions/_transaction_category'
import { isTransferTransaction } from '../models/transaction'

export const categoryRoutes = new Hono<Environment>()

categoryRoutes.get('/category/dropdown',async(c)=>{
  const db = c.env.DB
  const transactionId = c.req.query('transaction_id')
  const entry = transactionId ? await transactionDetail(db,transactionId) : undefined
  if (entry && !transactionCategoryEditable(entry)) throw new InputError('Transaction not found.',404)
  const categories = await rows<Category>(db,`SELECT * FROM categories WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1)
    ORDER BY name,id`)
  const selected = entry?entry.category_id:c.req.query('category_id')
  const roots = categories.filter(({parent_id})=>!parent_id).sort((left,right)=>Number(right.id===selected)-Number(left.id===selected))
  const frame = entry && c.req.header('Turbo-Frame')===categoryDropdownId(entry.id)?categoryDropdownId(entry.id):'category_dropdown'
  const action = entry ? `/transactions/${entry.id}/category` : undefined
  const choose = (category:Category) => <div class={`filterable-item flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1 hover:bg-container-inset-hover
    ${selected===category.id?'bg-container-inset':''}`} data-filter-name={category.name}>
    {entry?<form method="post" action={action} data-turbo-frame="_top" class="min-w-0 grow">
      <input type="hidden" name="_method" value="patch" />
      <input type="hidden" name="entry[entryable_type]" value="Transaction" />
      <input type="hidden" name="entry[entryable_attributes][id]" value={entry.transaction_id??entry.id} />
      <input type="hidden" name="entry[entryable_attributes][category_id]" value={category.id} />
      <button type="submit" class="flex w-full min-w-0 items-center gap-1.5 text-left focus:outline-none">
        {selected===category.id&&<Icon name="check" size="sm" />}
        {category.parent_id&&<Icon name="corner-down-right" size="sm" color="current" />}
        <span class="flex min-w-0 items-center gap-1 truncate rounded-full border px-1.5 py-1 text-sm font-medium"
          style={`background-color:color-mix(in oklab,${category.color} 10%,transparent);border-color:color-mix(in oklab,${category.color} 10%,transparent);color:${category.color}`}>
          {category.icon&&<Icon name={safeIconName(category.icon)} size="sm" color="current" />}{category.name}
        </span>
      </button>
    </form>:<span class="min-w-0 grow truncate text-sm">{category.name}</span>}
    {entry&&<Menu label={`Actions for ${category.name}`} items={[
      {text:'Edit',href:`/categories/${category.id}/edit`,icon:'pencil',frame:'modal'},
      {text:'Delete',href:`/categories/${category.id}/deletions/new`,icon:'trash-2',frame:'modal',destructive:true},
    ]} />}
  </div>
  return c.html(<turbo-frame id={frame}><div class="flex flex-col gap-2 p-2" data-controller="list-filter">
    <input type="search" placeholder="Search categories" aria-label="Search categories" autocomplete="off"
      data-list-filter-target="input" data-action="input->list-filter#filter" class="form-field__input" />
    <div data-list-filter-target="list" class="max-h-64 space-y-1 overflow-y-auto">
      <div class="hidden p-2 text-sm text-secondary" data-list-filter-target="emptyMessage">No matching categories</div>
      {roots.map((root)=><div class="space-y-1">{choose(root)}{categories.filter((category)=>category.parent_id===root.id).map(choose)}</div>)}
      {!categories.length&&<div class="space-y-3 p-4 text-center text-sm text-secondary"><p>No categories yet.</p>
        <form method="post" action="/categories/bootstrap" data-turbo-frame="_top"><Buttonish type="submit" variant="outline">Add default categories</Buttonish></form>
      </div>}
    </div>
    {entry&&<div class="space-y-1 border-t border-secondary pt-2">
      {entry.category_id&&<form method="post" action={action} data-turbo-frame="_top">
        <input type="hidden" name="_method" value="patch" />
        <input type="hidden" name="entry[entryable_type]" value="Transaction" />
        <input type="hidden" name="entry[entryable_attributes][id]" value={entry.transaction_id??entry.id} />
        <input type="hidden" name="entry[entryable_attributes][category_id]" value="" />
        <button class="flex w-full gap-2 rounded-lg px-2 py-1 text-left text-sm text-secondary hover:bg-surface-hover">− Clear category</button>
      </form>}
      <Buttonish href={`/categories/new?transaction_id=${entry.id}`} frame="modal" variant="outline">New category</Buttonish>
      {!isTransferTransaction(entry)&&<Buttonish href={`/transactions/${entry.id}/transfer_match/new`} frame="modal" variant="outline">Match transfer/payment</Buttonish>}
      <form method="post" action={`/transactions/${entry.id}`} data-turbo-frame="_top" class="flex items-center gap-2 px-2 py-1 text-sm">
        <input type="hidden" name="_method" value="patch" />
        <input type="hidden" name="entry[entryable_attributes][id]" value={entry.transaction_id??entry.id} />
        <input type="hidden" name="entry[excluded]" value={String(Number(!entry.excluded))} />
        <button type="submit" class="text-left">{entry.excluded?'Include':'Exclude'} from reports</button>
      </form>
    </div>}
  </div></turbo-frame>)
})

const catalog = [
  { path: '/categories', title: 'Categories', singular:'Category', table: 'categories' },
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
  const spacing = subcategory ? 'pb-4' : hasSubcategories ? 'pt-4 pb-4' : 'py-4'
  return <div id={`category_${category.id}`} class={`flex items-center justify-between gap-3 px-4 ${spacing} bg-container`}>
    <div class="flex min-w-0 items-center gap-2.5">
      {subcategory && <span class="ml-2" style={`color:${category.color}`}><Icon name="corner-down-right" size="sm" color="current" /></span>}
      <span class="flex min-w-0 items-center gap-1 truncate rounded-full border px-1.5 py-1 text-sm font-medium"
        style={`background-color:color-mix(in oklab, ${category.color} 10%, transparent);border-color:color-mix(in oklab, ${category.color} 10%, transparent);color:${category.color}`}>
        <Icon name={safeIconName(category.icon)} size="sm" color="current" />{category.name}
      </span>
    </div>
    <Menu label={`Actions for ${category.name}`} items={categoryMenuItems(category, path)} />
  </div>
}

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
    `INSERT INTO categories(id,name,classification,color,icon,created_at,updated_at,family_id)
      SELECT ?,?,?,?,?,?,?,f.family_id FROM family_preferences f WHERE f.id=1
      AND NOT EXISTS(SELECT 1 FROM categories WHERE family_id=f.family_id AND name=?) ON CONFLICT DO NOTHING`,
    crypto.randomUUID(),name,classification,color,icon,now,now,name)),touchLedger(c.env.DB)])
  return redirectWithFlash(c,backPath(c,'/categories'),'Default categories created successfully')
})

async function categoryValidation(c:AppContext,fields:Record<string,string|string[]>,message:string,id?:string,transactionId?:string) {
  const scope = 'family_id=(SELECT family_id FROM family_preferences WHERE id=1)'
  const [stored,parents,child] = await Promise.all([
    id?first<Category>(c.env.DB,`SELECT * FROM categories WHERE id=? AND ${scope}`,id):null,
    rows<Category>(c.env.DB,`SELECT * FROM categories WHERE ${scope} AND parent_id IS NULL ORDER BY name`),
    id?first(c.env.DB,`SELECT 1 FROM categories WHERE parent_id=? AND ${scope} LIMIT 1`,id):null,
  ])
  const value = (key:string)=>{
    const field = fields[`category[${key}]`]??fields[key]
    return Array.isArray(field)?field.at(-1):field
  }
  const color = value('color')
  const category:Category = {id:id??'',name:value('name')??stored?.name??'',
    classification:value('classification')==='income'?'income':'expense',parent_id:value('parent_id')||null,
    icon:value('lucide_icon')??value('icon')??stored?.icon??'shapes',
    color:color&&/^#[0-9a-f]{6}$/i.test(color)?color:stored?.color??'#6172f3'}
  const title = stored?'Edit category':'New category'
  const action = id?'/categories/'+id:'/categories'+(transactionId?'?transaction_id='+encodeURIComponent(transactionId):'')
  return render(c,title,<Dialog title={title}>
    <form method="post" action={action} class="space-y-4">
      {id && <input type="hidden" name="_method" value="patch" />}
      <Notice error message={message} />
      <CategoryFields category={category} parents={parents} hasChildren={Boolean(child)} />
      <section><Buttonish type="submit">{id?'Update Category':'Create Category'}</Buttonish></section>
    </form>
  </Dialog>,422,{frame:'modal'})
}

for (const resource of catalog) {
  categoryRoutes.get(resource.path+'/new',async(c)=>{
    const parents=resource.table==='categories'
      ? await rows<Category>(c.env.DB,"SELECT * FROM categories WHERE parent_id IS NULL AND family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY name")
      : []
    return render(c,'New '+resource.singular,<Dialog title={'New '+resource.singular}>
      <form method="post" action={resource.path+(c.req.query('transaction_id')?'?transaction_id='+encodeURIComponent(c.req.query('transaction_id')!):'')} class="space-y-4">
        <CategoryFields parents={parents} hasChildren={false} />
        <section><Buttonish type="submit">Create Category</Buttonish></section>
      </form>
    </Dialog>,200,{frame:'modal'})
  })
  categoryRoutes.get(resource.path+'/:id/edit',async(c)=>{
    const familyScope = 'family_id=(SELECT family_id FROM family_preferences WHERE id=1)'
    const [item,parents]=await Promise.all([
      first<Category>(c.env.DB,`SELECT * FROM ${resource.table} WHERE id=? AND ${familyScope}`,c.req.param('id') ?? ''),
      rows<Category>(c.env.DB,`SELECT * FROM categories WHERE ${familyScope} ORDER BY name`),
    ])
    if(!item) return c.notFound()
    const hasChildren=resource.table==='categories' && Boolean(await first(c.env.DB,
      'SELECT id FROM categories WHERE parent_id=? AND family_id=(SELECT family_id FROM family_preferences WHERE id=1) LIMIT 1',item.id))
    return render(c,'Edit category',<Dialog title="Edit category">
      <form method="post" action={resource.path+'/'+item.id} class="space-y-4">
        <input type="hidden" name="_method" value="patch" />
        <CategoryFields category={item} parents={parents} hasChildren={hasChildren} />
        <section><Buttonish type="submit">Update Category</Buttonish></section>
      </form>
    </Dialog>,200,{frame:'modal'})
  })
  categoryRoutes.get(resource.path, async (c) => {
    const categories = await rows<CategoryListItem>(c.env.DB, `SELECT c.*,EXISTS(SELECT 1 FROM entries e WHERE e.category_id=c.id AND e.kind IN ('transaction','transfer')) AS has_transactions
      FROM categories c WHERE c.family_id=(SELECT family_id FROM family_preferences WHERE id=1) ORDER BY c.name`)
    const group = (classification: Category['classification'], title: string) => {
      const members = categories.filter((category) => category.classification === classification)
      if (!members.length) return null
      const roots = members.filter((category) => !category.parent_id)
      return <div class="rounded-xl bg-container-inset space-y-1 p-1">
        <div class="flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-secondary uppercase">
          <span>{title}</span><span class="text-subdued">·</span><span>{members.length}</span>
        </div>
        <div class="shadow-border-xs rounded-lg bg-container">
          <div class="overflow-hidden rounded-lg">
          {roots.map((root, index) => {
            const subcategories = members.filter((category) => category.parent_id === root.id)
            return <>
              <CategoryIndexRow category={root} path={resource.path} hasSubcategories={subcategories.length > 0} />
              {subcategories.map((category) => <CategoryIndexRow category={category} path={resource.path} subcategory />)}
              {index < roots.length - 1 && <hr class="border-divider mx-4" />}
            </>
          })}
          </div>
        </div>
      </div>
    }
    return render(c, 'Categories', <>
      <Heading title="Categories">
        <Menu items={[{ text: 'Delete all', href: `${resource.path}/destroy_all`, icon: 'trash-2', method: 'delete',
          confirm: resourceDeletionConfirm('all categories', true) }]} />
        <Buttonish href={`${resource.path}/new`} frame="modal" variant="primary" icon="plus">New category</Buttonish>
      </Heading>
      <Panel>{categories.length ? <div class="space-y-4">{group('income', 'Income categories')}{group('expense', 'Expense categories')}</div>
        : <div class="flex items-center justify-center py-20">
          <div class="flex max-w-[500px] flex-col items-center text-center">
            <p class="mb-4 text-sm text-secondary">No categories found</p>
            <div class="flex items-center gap-2"><PostButton action="/categories/bootstrap">Use defaults (recommended)</PostButton>
              <Buttonish href="/categories/new" frame="modal" variant="outline" icon="plus">New category</Buttonish></div>
          </div>
        </div>}</Panel>
    </>)
  })
  categoryRoutes.post(resource.path, async (c) => {
    const data=await form(c)
    const transactionId=typeof data.transaction_id==='string'?data.transaction_id:c.req.query('transaction_id')
    const entry=resource.table==='categories'&&transactionId?await transactionDetail(c.env.DB,transactionId):undefined
    if(entry&&!transactionCategoryEditable(entry)) throw new InputError('Transaction not found.',404)
    let id:string
    try {
      id = await saveLabel(c.env.DB,resource.table,data)
    } catch (error) {
      if (!(error instanceof InputError) || error.status!==422 || c.req.header('Accept')?.includes('application/json')) throw error
      if (resource.table==='categories') return categoryValidation(c,data,error.message,undefined,transactionId)
      throw error
    }
    if(entry) {
      await c.env.DB.batch([
        sql(c.env.DB,'UPDATE entries SET category_id=?,category_locked=1,updated_at=? WHERE id=?',id,new Date().toISOString(),entry.id),
        touchLedger(c.env.DB),
      ])
    }
    if (resource.table==='categories') {
      const destination = backPath(c,entry?'/transactions/'+entry.id:resource.path)
      await storeFlash(c, 'Category created successfully')
      if (c.req.header('Accept')?.includes('text/vnd.turbo-stream.html')) {
        return c.html(<turbo-stream action="redirect" target={destination}><template></template></turbo-stream>,200,
          {'Content-Type':'text/vnd.turbo-stream.html; charset=UTF-8',Vary:'Accept'})
      }
      return c.redirect(destination,303)
    }
    return c.redirect(resource.path,303)
  })
  categoryRoutes.on(['PUT','PATCH','POST'], resource.path + '/:id', async (c) => {
    const data = await form(c)
    const id = c.req.param('id')
    try {
      await saveLabel(c.env.DB,resource.table,data,id)
    } catch (error) {
      if (resource.table==='categories' && error instanceof InputError && error.status===422 &&
        !c.req.header('Accept')?.includes('application/json')) return categoryValidation(c,data,error.message,id)
      throw error
    }
    const destination = backPath(c, resource.path)
    await storeFlash(c, 'Category updated successfully')
    if (c.req.header('Accept')?.includes('text/vnd.turbo-stream.html')) {
      return c.html(<turbo-stream action="redirect" target={destination}><template></template></turbo-stream>,200,
        {'Content-Type':'text/vnd.turbo-stream.html; charset=UTF-8',Vary:'Accept'})
    }
    return c.redirect(destination,303)
  })
  categoryRoutes.delete(`${resource.path}/destroy_all`,async(c)=>{
    await c.env.DB.batch([sql(c.env.DB,'DELETE FROM categories WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1)'),touchLedger(c.env.DB)])
    return redirectWithFlash(c,backPath(c,resource.path),'All categories deleted')
  })
  categoryRoutes.delete(resource.path+'/:id',async(c)=>{
    const familyScope = 'family_id=(SELECT family_id FROM family_preferences WHERE id=1)'
    const id=c.req.param('id') ?? ''
    if(!await first(c.env.DB,`SELECT id FROM ${resource.table} WHERE id=? AND ${familyScope}`,id)) return c.notFound()
    await deleteLabel(c.env.DB,resource.table,id)
    return redirectWithFlash(c,backPath(c,resource.path),'Category deleted successfully')
  })
}

for (const resource of [{path:'/categories',table:'categories' as const}]) {
  categoryRoutes.get(`${resource.path}/:id/deletions/new`,async(c)=>{
    const familyId="family_id=(SELECT family_id FROM family_preferences WHERE id=1)"
    const item=await first<{id:string;name:string}>(c.env.DB,`SELECT id,name FROM ${resource.table} WHERE id=? AND ${familyId}`,c.req.param('id'))
    if(!item) return c.notFound()
    const replacements=await rows<{id:string;name:string}>(c.env.DB,`SELECT id,name FROM ${resource.table} WHERE id!=? AND ${familyId} ORDER BY name`,item.id)
    const noun=resource.table==='categories'?'category':'tag'
    const field=resource.table==='categories'?'replacement_category_id':'replacement_tag_id'
    const unassignedText=resource.table==='categories'?`Delete "${item.name}" and leave uncategorized`:`Delete "${item.name}"`
    const reassignedText=resource.table==='categories'?`Delete "${item.name}" and assign new category`:`Delete "${item.name}" and assign new tag`
    return render(c,`Delete ${noun}`,<Dialog title={`Delete ${noun}?`}>
      <p class="text-sm text-secondary mb-4">Choose an item to reassign existing transactions to, or leave them ${resource.table==='categories'?'uncategorized':'without this tag'}.</p>
      <form method="post" action={`${resource.path}/${item.id}/deletions`} data-turbo="false" data-controller="deletion"
        data-deletion-submit-text-when-not-replacing-value={unassignedText} data-deletion-submit-text-when-replacing-value={reassignedText} class="space-y-3">
        <Select name={field} label={resource.table==='categories'?'Category':'Tag'} placeholder={`Select ${noun}`} options={itemOptions(replacements)}
          data-deletion-target="replacementField" data-action="deletion#chooseSubmitButton" />
        <button type="submit" data-deletion-target="destructiveSubmitButton"
          class="w-full rounded-lg border border-destructive px-3 py-2 text-sm font-medium text-red-600">{unassignedText}</button>
        <button type="submit" data-deletion-target="safeSubmitButton" hidden
          class="w-full rounded-lg border border-secondary bg-container px-3 py-2 text-center text-sm font-medium hover:bg-container-hover">Delete and reassign</button>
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
    await c.env.DB.batch([
      sql(c.env.DB,'UPDATE entries SET category_id=? WHERE category_id=? AND account_id IN (SELECT id FROM accounts WHERE family_id=(SELECT family_id FROM family_preferences WHERE id=1))',replacement,id),
      sql(c.env.DB,`DELETE FROM categories WHERE id=? AND ${familyId}`,id),touchLedger(c.env.DB),
    ])
    return redirectWithFlash(c,backPath(c,'/transactions'),'Transaction category deleted successfully')
  })

}

function CategoryFields({ category, parents, hasChildren }: { category?: Category; parents: Category[]; hasChildren: boolean }) {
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
                  <input type="radio" name="category[color]" value={preset} checked={color === preset} class="peer sr-only"
                    data-action="change->category#handleColorChange" />
                  <span class="h-6 w-6 cursor-pointer rounded-full peer-checked:ring-2 peer-checked:ring-offset-2 peer-checked:ring-gray-500" style={`background-color:${preset}`} />
                </label>)}
                <label class="relative">
                  <input type="radio" name="category[color]" value="custom-color" checked={!presetColor} class="peer sr-only"
                    data-category-target="colorPickerRadioBtn" />
                  <span data-category-target="pickerBtn" class="block h-6 w-6 cursor-pointer rounded-full peer-checked:ring-2 peer-checked:ring-offset-2 peer-checked:ring-blue-500"
                    style="background:conic-gradient(red,orange,yellow,lime,green,teal,cyan,blue,indigo,purple,magenta,pink,red)" />
                </label>
              </div>
              <div data-category-target="paletteSection" class="hidden flex-col gap-2">
                <div class="flex w-full items-center gap-2">
                  <div data-category-target="colorPreview" class="h-6 w-6 cursor-pointer rounded-full" style={`background-color:${color}`} />
                  <input data-category-target="colorInput" type="text" name="category[color]" value={color} required maxLength={7} pattern="^#[0-9a-fA-F]{6}$"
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
                  <input type="radio" name="category[lucide_icon]" value={icon} checked={category?.icon === icon} class="peer sr-only"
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
      <Select label="Classification" name="category[classification]" selected={category?.classification ?? 'expense'} required
        options={[{ value: 'income', label: 'Income' }, { value: 'expense', label: 'Expense' }]} />
      <Field label="Name" name="category[name]" value={category?.name} placeholder="Category name" autofocus required />
      {!hasChildren && <Select label="Parent category (optional)" name="category[parent_id]" placeholder="(unassigned)"
        options={itemOptions(parentCategories)} selected={category?.parent_id} data-action="change->category#handleParentChange" />}
    </div>
  </div>
}

