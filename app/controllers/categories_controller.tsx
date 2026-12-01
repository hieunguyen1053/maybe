import { Hono } from 'hono'
import { first, InputError, rows, sql, touchLedger } from '../models/application_record'
import { form, redirect, render } from './application_controller'
import { deleteLabel, getEntry, saveLabel, type Category, type Merchant, type Tag } from '../models/ledger'
import type { Environment } from '../../config/worker_types'
import { Empty, Field, Heading, itemOptions, Panel, Select } from '../views/layouts/application'
import { Buttonish, Dialog } from '../components/DS/buttonish'

export const categoryRoutes = new Hono<Environment>()

categoryRoutes.get('/category/dropdown', async (c) => {
  const transactionId=c.req.query('transaction_id')
  const transaction=transactionId ? await getEntry(c.env.DB,transactionId) : undefined
  if(transaction && transaction.kind!=='transaction') throw new InputError('Transaction not found.',404)
  const categories=await rows<Category>(c.env.DB,'SELECT * FROM categories ORDER BY name COLLATE NOCASE')
  const roots=categories.filter((category)=>!category.parent_id)
  const selected=transaction?.category_id ?? c.req.query('category_id')
  const choose=(category:Category)=> <form method="post" action={`/transactions/${transaction!.id}/category`} data-turbo-frame="_top">
    <input type="hidden" name="entry[entryable_attributes][id]" value={transaction!.id} />
    <input type="hidden" name="entry[entryable_attributes][category_id]" value={category.id} />
    <button class={`flex w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-sm hover:bg-surface-hover ${selected===category.id?'bg-surface-inset':''}`}>
      {selected===category.id && <span aria-label="Selected">✓</span>}{category.parent_id && <span aria-hidden="true">↳</span>}{category.name}
    </button>
  </form>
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

for (const resource of catalog) {
  categoryRoutes.get(resource.path+'/new',async(c)=>{
    const parents=await rows<Category>(c.env.DB,"SELECT * FROM categories WHERE parent_id IS NULL ORDER BY name")
    return render(c,'New '+resource.singular,<Dialog title={'New '+resource.singular}>
      <form method="post" action={resource.path+(c.req.query('transaction_id')?'?transaction_id='+encodeURIComponent(c.req.query('transaction_id')!):'')} class="grid gap-3">
        <LabelFields resource={resource.table} parents={parents} />
        <Buttonish type="submit">Save</Buttonish>
      </form>
    </Dialog>,200,{frame:'modal'})
  })
  categoryRoutes.get(resource.path+'/:id/edit',async(c)=>{
    const [item,parents]=await Promise.all([
      first<Category|Tag|Merchant>(c.env.DB,'SELECT * FROM '+resource.table+' WHERE id=?',c.req.param('id') ?? ''),
      rows<Category|Tag|Merchant>(c.env.DB,'SELECT * FROM '+resource.table+' ORDER BY name'),
    ])
    if(!item) return c.notFound()
    return render(c,'Edit '+item.name,<Dialog title={'Edit '+item.name}>
      <form method="post" action={resource.path+'/'+item.id} class="grid gap-3">
        <LabelFields resource={resource.table} item={item} parents={parents} />
        <Buttonish type="submit">Save changes</Buttonish>
      </form>
    </Dialog>,200,{frame:'modal'})
  })
  categoryRoutes.get(resource.path, async (c) => {
    const items = await rows<Category | Tag | Merchant>(c.env.DB, 'SELECT * FROM ' + resource.table + ' ORDER BY name')
    return render(c, resource.title, <>
      <Heading title={resource.title}><a class="button-secondary" href="/transactions">Back to Transactions</a></Heading>
      <Panel title="Add new"><form method="post" action={resource.path} class="grid items-end gap-3 sm:grid-cols-3">
        <LabelFields resource={resource.table} parents={items} /><div><button class="button">Save</button></div>
      </form></Panel>
      <Panel title={resource.title}>{items.length ? <ul class="divide-y divide-gray-200">
        {items.map((item) => <li class="py-3">
          <details><summary class="flex cursor-pointer items-center gap-2 text-sm font-medium">
            {'color' in item && <span class="h-3 w-3 rounded-full" style={'background-color:'+(item.color ?? '#6172f3')} />}{item.name}
          </summary>
            <form method="post" action={`${resource.path}/${item.id}`} class="my-3 grid items-end gap-3 sm:grid-cols-3">
              <LabelFields resource={resource.table} item={item} parents={items} />
              <div><button class="button-secondary">Save changes</button></div>
            </form>
            {resource.table==='categories' ? <Buttonish href={`${resource.path}/${item.id}/deletions/new`} frame="modal" variant="outline" classes="text-red-600">Delete</Buttonish> :
              resource.table==='tags' ? <Buttonish href={`${resource.path}/${item.id}/deletions/new`} frame="modal" variant="outline" classes="text-red-600">Delete</Buttonish> :
              <a href={`${resource.path}/${item.id}`} data-turbo-method="delete" class="button-secondary text-red-600">Delete</a>}
          </details>
        </li>)}</ul> : <Empty>No data yet.</Empty>}</Panel>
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
  categoryRoutes.post(resource.path + '/:id/delete', async (c) => {
    await deleteLabel(c.env.DB, resource.table, c.req.param('id') ?? '')
    return redirect(c, resource.path)
  })
  categoryRoutes.delete(resource.path+'/:id',async(c)=>{
    await deleteLabel(c.env.DB,resource.table,c.req.param('id') ?? '')
    return redirect(c,resource.path,`${resource.singular} deleted`)
  })
}

for (const resource of [{path:'/categories',table:'categories' as const},{path:'/tags',table:'tags' as const}]) {
  categoryRoutes.get(`${resource.path}/:id/deletions/new`,async(c)=>{
    const item=await first<{id:string;name:string}>(c.env.DB,`SELECT id,name FROM ${resource.table} WHERE id=?`,c.req.param('id'))
    if(!item) return c.notFound()
    const replacements=await rows<{id:string;name:string}>(c.env.DB,`SELECT id,name FROM ${resource.table} WHERE id!=? ORDER BY name`,item.id)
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
    if(replacement && !await first(c.env.DB,`SELECT id FROM ${resource.table} WHERE id=?`,replacement)) throw new InputError('Replacement item not found.',404)
    if(resource.table==='categories') {
      await c.env.DB.batch([
        sql(c.env.DB,'UPDATE entries SET category_id=? WHERE category_id=?',replacement,id),
        sql(c.env.DB,'DELETE FROM categories WHERE id=?',id),touchLedger(c.env.DB),
      ])
    } else {
      await c.env.DB.batch([
        ...(replacement?[sql(c.env.DB,'INSERT OR IGNORE INTO entry_tags(entry_id,tag_id) SELECT entry_id,? FROM entry_tags WHERE tag_id=?',replacement,id)]:[]),
        sql(c.env.DB,'DELETE FROM tags WHERE id=?',id),touchLedger(c.env.DB),
      ])
    }
    return redirect(c,resource.path,`${nounLabel(resource.table)} deleted`)
  })
  categoryRoutes.delete(`${resource.path}/destroy_all`,async(c)=>{
    await c.env.DB.batch([sql(c.env.DB,'DELETE FROM '+resource.table),touchLedger(c.env.DB)])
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
  await c.env.DB.batch([...defaults.map(([name,color,icon,classification])=>sql(c.env.DB,
    'INSERT INTO categories(id,name,classification,color,icon) VALUES (?,?,?,?,?) ON CONFLICT(name,classification) DO NOTHING',
    crypto.randomUUID(),name,classification,color,icon)),touchLedger(c.env.DB)])
  return redirect(c,'/categories','Default categories added')
})

function LabelFields({ resource, item, parents }: { resource: 'categories' | 'tags' | 'merchants'; item?: Tag | Category | Merchant; parents: (Tag | Category | Merchant)[] }) {
  const category = item && 'classification' in item ? item : undefined
  const defaultColor = resource==='categories' ? '#6172f3' : resource==='tags' ? '#e99537' : '#6471eb'
  return <>
    <Field label="Name" name="name" value={item?.name} required />
    <Field label="Color" name="color" type="color" value={item && 'color' in item ? item.color ?? defaultColor : defaultColor} />
    {resource === 'categories' && <>
      <Select label="Classification" name="classification" selected={category?.classification ?? 'expense'}
        options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }]} />
      <Select label="Parent category" name="parent_id" placeholder="None"
        options={itemOptions(parents.filter((p) => p.id !== item?.id && 'parent_id' in p && !p.parent_id))} selected={category?.parent_id} />
    </>}
  </>
}

