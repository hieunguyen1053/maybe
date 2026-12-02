import { Hono, type Context } from 'hono'
import { Buttonish, Dialog, TurboFrame } from '../components/DS/buttonish'
import { autoMatchTransfer, matchTransfer, transferCandidates } from '../models/transfer/matcher'
import { allAccounts, getAccount, getEntry, insertEntry } from '../models/ledger'
import { TransactionsIndex } from '../views/transactions/index'
import { NewTransaction } from '../views/transactions/new'
import { familyToday, familyTimeZone, first, InputError, minimumEntryDate, sql, touchLedger } from '../models/application_record'
import { backPath, form, redirect, render } from './application_controller'
import { assignedMerchants, bulkTransactions, choices, deleteEntry, queryEntries, saveTransaction, transactionDetail, type Merchant, type Tag } from '../models/ledger'
import type { Environment } from '../../config/worker_types'
import { accountOptions, Field, flowMoney, Heading, Panel, PostButton, Select, itemOptions } from '../views/layouts/application'
import { TransactionShow } from '../views/transactions/show'
import { entryUrl } from '../views/transactions/_table'
import { Money } from '../../lib/money'
import { hasCategoryRule } from '../models/rule'
import { transactionPageFromParams, transactionPageParams, type TransactionPage } from '../models/transaction/search_params'

export const transactionRoutes = new Hono<Environment>()

async function storeTransactionPage(c: Context<Environment>, page: TransactionPage) {
  await sql(c.env.DB, `UPDATE sessions SET settings=json_set(settings,'$.prev_transaction_page_params',json(?)) WHERE digest=?`,
    JSON.stringify(page), c.get('sessionDigest')).run()
}

async function categoryRulePrompt(c:Context<Environment>,entryId:string,previousCategory:string|null,nextCategory:string|null) {
  if(!nextCategory || nextCategory===previousCategory) return null
  const user=c.get('user')
  const dismissed=user.rule_prompt_dismissed_at ? Date.parse(user.rule_prompt_dismissed_at) : 0
  if(user.rule_prompts_disabled || (dismissed && Date.now()-dismissed<86_400_000) || await hasCategoryRule(c.env.DB,nextCategory)) return null
  const entry=await getEntry(c.env.DB,entryId)
  if(entry.kind!=='transaction') return null
  const category=await first<{name:string}>(c.env.DB,'SELECT name FROM categories WHERE id=?',nextCategory)
  if(!category) return null
  const query=new URLSearchParams({notice:`Updated to ${category.name}`,cta_category_id:nextCategory,cta_category_name:category.name})
  return c.redirect(`/transactions/${entryId}?${query.toString()}`,303)
}

transactionRoutes.get('/transactions', async (c) => {
  const params = new URL(c.req.url).searchParams
  if (!params.size) {
    const stored = await first<{ transaction_page: string | null }>(c.env.DB,
      `SELECT json_extract(settings,'$.prev_transaction_page_params') AS transaction_page FROM sessions WHERE digest=?`, c.get('sessionDigest'))
    const previous = stored?.transaction_page ? JSON.parse(stored.transaction_page) as TransactionPage : undefined
    if (previous && (Object.keys(previous.q).length || previous.page || previous.per_page)) {
      const restored = transactionPageParams({ ...previous, page:previous.page ?? '1', per_page:previous.per_page ?? '50' })
      return redirect(c, `/transactions?${restored}`)
    }
  }
  const page = transactionPageFromParams(params)
  await storeTransactionPage(c, page)
  const query: Record<string, string> = {}
  if (page.page) query.page = String(Number.parseInt(page.page, 10))
  if (page.per_page) query.per_page = String(Number.parseInt(page.per_page, 10))
  const arrays: Record<string, string[]> = {}
  for (const [key, value] of Object.entries(page.q)) {
    if (Array.isArray(value)) arrays[key] = value
    else query[key] = value
  }
  const [results, options, merchants] = await Promise.all([
    queryEntries(c.env.DB, query, arrays, false, { web:true, defaultPerPage:20, lastPageOnOverflow:true }),
    choices(c.env.DB), assignedMerchants(c.env.DB),
  ])
  return render(c, 'Transactions', <TransactionsIndex items={results.entries} choices={{ ...options, merchants }} state={page}
    totals={results.totals} pagination={results.pagination} />)
})
transactionRoutes.get('/transactions/new', async (c) => {
  const [options,todayDate,timeZone,family] = await Promise.all([
    choices(c.env.DB),familyToday(c.env.DB),familyTimeZone(c.env.DB),first<{currency:string}>(c.env.DB,'SELECT currency FROM family_preferences WHERE id=1'),
  ])
  const nature = c.req.query('nature') === 'inflow' ? 'inflow' : 'outflow'
  const selectedAccount=options.accounts.find((item)=>item.id===c.req.query('account_id'))
  return render(c, 'New transaction', <NewTransaction {...options} account={c.req.query('account_id')} nature={nature}
    todayDate={todayDate} minimumDate={minimumEntryDate(timeZone)} defaultCurrency={selectedAccount?.currency??family?.currency??'VND'} />, 200, { frame: 'modal' })
})
transactionRoutes.post('/transactions', async (c) => {
  const data = await form(c)
  const original = Object.hasOwn(data, 'entry[name]')
  if (!original) {
    const id = await saveTransaction(c.env.DB, { ...data, excluded: data.excluded === '1' })
    await autoMatchTransfer(c.env.DB,id)
    const prompt=await categoryRulePrompt(c,id,null,typeof data.category_id==='string'?data.category_id:null)
    if(prompt) return prompt
    return redirect(c, `/transactions/${id}`)
  }
  const fields = ['account_id','name','date','amount','nature','notes','currency']
  const entry: Record<string, string | string[] | undefined> = Object.fromEntries(fields.map((field) => [field, data[`entry[${field}]`]]))
  entry.category_id = data['entry[entryable_attributes][category_id]']
  entry.transaction_kind=data['entry[entryable_attributes][kind]']
  const tags = data['entry[entryable_attributes][tag_ids][]']
  entry.tag_ids = Array.isArray(tags) ? tags.filter(Boolean) : tags || undefined
  try {
    const id = await saveTransaction(c.env.DB, entry)
    await autoMatchTransfer(c.env.DB,id)
    const prompt=await categoryRulePrompt(c,id,null,typeof entry.category_id==='string'?entry.category_id:null)
    if(prompt) return prompt
  } catch (error) {
    if (!(error instanceof InputError)) throw error
    const [options,todayDate,timeZone,family] = await Promise.all([
      choices(c.env.DB),familyToday(c.env.DB),familyTimeZone(c.env.DB),first<{currency:string}>(c.env.DB,'SELECT currency FROM family_preferences WHERE id=1'),
    ])
    const selectedAccount=options.accounts.find((item)=>item.id===entry.account_id)
    return render(c, 'New transaction', <NewTransaction {...options} nature={entry.nature === 'inflow' ? 'inflow' : 'outflow'} input={entry}
      todayDate={todayDate} minimumDate={minimumEntryDate(timeZone)} defaultCurrency={selectedAccount?.currency??family?.currency??'VND'} error={error.message} />,
      422, { frame: 'modal' })
  }
  const previous = c.req.header('referer')
  const url = previous ? new URL(previous) : null
  const destination = url?.origin === new URL(c.req.url).origin && (url.pathname === '/transactions' || url.pathname.startsWith('/accounts/'))
    ? url.pathname + url.search : '/accounts/' + entry.account_id
  return redirect(c, destination, 'Transaction created')
})
transactionRoutes.post('/transactions/bulk', async (c) => {
  await bulkTransactions(c.env.DB, await form(c))
  return redirect(c, '/transactions', 'Transaction updated')
})
transactionRoutes.get('/transactions/bulk_update/new', async (c) => {
  const [options,todayDate] = await Promise.all([choices(c.env.DB),familyToday(c.env.DB)])
  return c.html(<TurboFrame id="bulk_transaction_edit_drawer"><dialog data-controller="DS--dialog" data-DS--dialog-auto-open-value="true"
    class="h-full w-full bg-transparent backdrop:bg-overlay"><div class="flex justify-end h-full">
    <div class="w-full lg:w-[550px] h-full p-4 bg-container rounded-xl" data-DS--dialog-target="content">
      <div data-bulk-select-target="bulkEditDrawerHeader"><h2 class="text-lg font-medium">Edit transactions</h2></div>
      <form action="/transactions/bulk_update" method="post" data-turbo-frame="_top" class="space-y-4 mt-4">
        <Field label="Date" name="bulk_update[date]" type="date" max={todayDate} />
        <Select label="Category" name="bulk_update[category_id]" options={itemOptions(options.categories)} placeholder="Select a category" />
        <Select label="Merchant" name="bulk_update[merchant_id]" options={itemOptions(options.merchants)} placeholder="Select a merchant" />
        <label class="grid gap-1.5"><span class="text-sm font-medium">Tags</span>
          <select class="form-field__input h-40" name="bulk_update[tag_ids][]" multiple>
            <option value="">(none)</option>{options.tags.map((tag)=><option value={tag.id}>{tag.name}</option>)}
          </select>
        </label>
        <label class="grid gap-1.5"><span class="text-sm font-medium">Notes</span>
          <textarea class="form-field__input" name="bulk_update[notes]" rows={5} placeholder="Enter a note to apply to selected transactions" />
        </label>
        <button type="button" class="button" data-bulk-select-scope-param="bulk_update" data-action="bulk-select#submitBulkRequest">Save</button>
      </form>
    </div></div></dialog></TurboFrame>)
})
transactionRoutes.post('/transactions/bulk_update', async (c) => {
  const data = await form(c)
  await bulkTransactions(c.env.DB, {
    ids:data['bulk_update[entry_ids][]'],action:'update',date:data['bulk_update[date]'],notes:data['bulk_update[notes]'],
    category_id:data['bulk_update[category_id]'],merchant_id:data['bulk_update[merchant_id]'],tag_ids:data['bulk_update[tag_ids][]'],
  })
  return redirect(c, '/transactions', 'Transactions updated')
})
transactionRoutes.post('/transactions/bulk_deletion', async (c) => {
  const count=await bulkTransactions(c.env.DB,{ids:(await form(c))['bulk_delete[entry_ids][]'],action:'delete'})
  return redirect(c,backPath(c,'/transactions'),`${count} transaction${count===1?'':'s'} deleted`)
})
transactionRoutes.on(['DELETE', 'POST'], '/transactions/clear_filter', async (c) => {
  if (c.req.method === 'POST' && (await form(c))._method !== 'delete') return c.notFound()
  const params = new URL(c.req.url).searchParams
  const key = params.get('param_key')
  const value = params.get('param_value')
  const page = transactionPageFromParams(params)
  if (key && Object.hasOwn(page.q, key)) {
    const current = page.q[key]
    const retained = Array.isArray(current) ? current.filter((item) => item !== value) : []
    if (retained.length) page.q[key] = retained
    else delete page.q[key]
  }
  if (!page.q.amount) delete page.q.amount_operator
  await storeTransactionPage(c, page)
  const target = transactionPageParams(page)
  if (!Object.keys(page.q).length) target.set('filter_cleared', '1')
  return redirect(c, `/transactions?${target}`)
})
transactionRoutes.get('/transactions/:id/transfer_match/new', async (c) => {
  const entry = await getEntry(c.env.DB, c.req.param('id'))
  const [candidates,accounts] = await Promise.all([transferCandidates(c.env.DB, entry,true),allAccounts(c.env.DB)])
  const targets=accounts.filter((account)=>account.id!==entry.account_id)
  return render(c, 'Match transfer', <Dialog title="Match transfer" variant="drawer">
    <div class="space-y-5">
      {candidates.length ? <section><h3 class="text-sm font-medium mb-2">Match an existing transaction</h3><ul class="space-y-3">{candidates.map((other) => <li><form method="post" action={`/transactions/${entry.id}/transfer_match`} data-turbo-frame="_top">
        <input type="hidden" name="transfer_match[method]" value="existing" /><input type="hidden" name="transfer_match[matched_entry_id]" value={other.id} />
        <div class="flex items-center justify-between gap-3"><div><p>{other.name}</p><p class="text-sm text-secondary">{other.account_name} · {other.date}</p></div>
          <Buttonish type="submit">Match</Buttonish></div>
      </form></li>)}</ul></section> : <p class="text-sm text-secondary">No matching transactions found in your other accounts.</p>}
      {targets.length>0 && <section><h3 class="text-sm font-medium mb-2">Create a new transfer</h3>
        <form method="post" action={`/transactions/${entry.id}/transfer_match`} data-turbo-frame="_top" class="space-y-3">
          <input type="hidden" name="transfer_match[method]" value="new" />
          <Select name="transfer_match[target_account_id]" label="Other account" options={accountOptions(targets)} required />
          <Buttonish type="submit">Create transfer</Buttonish>
        </form>
      </section>}
    </div>
  </Dialog>, 200, { frame: 'drawer' })
})
transactionRoutes.post('/transactions/:id/transfer_match', async (c) => {
  const data = await form(c)
  const sourceId=c.req.param('id')
  if(data['transfer_match[method]']==='new') {
    const source=await getEntry(c.env.DB,sourceId)
    if(source.kind!=='transaction') throw new InputError('Only transactions can be matched as transfers.',409)
    const target=await getAccount(c.env.DB,data['transfer_match[target_account_id]'])
    if(target.id===source.account_id) throw new InputError('Select a different account.')
    const sourceAccount=await getAccount(c.env.DB,source.account_id)
    const counterpartId=crypto.randomUUID()
    await c.env.DB.batch([
      insertEntry(c.env.DB,counterpartId,{accountId:target.id,date:source.date,name:'Transfer to '+(source.amount.startsWith('-')?sourceAccount.name:target.name),
        amount:new Money(source.amount).negated().toFixed(),currency:source.currency}),
      touchLedger(c.env.DB),
    ])
    try { await matchTransfer(c.env.DB,sourceId,counterpartId) }
    catch(error) {
      await c.env.DB.batch([sql(c.env.DB,'DELETE FROM entries WHERE id=?',counterpartId),touchLedger(c.env.DB)])
      throw error
    }
  } else {
    await matchTransfer(c.env.DB,sourceId,String(data['transfer_match[matched_entry_id]'] ?? ''))
  }
  return redirect(c, '/transactions', 'Transfer matched')
})
transactionRoutes.on(['PATCH','PUT','POST'],'/transactions/:id/category',async(c)=>{
  const id=c.req.param('id')
  const data=await form(c)
  const nestedId=data['entry[entryable_attributes][id]']
  if(typeof nestedId==='string'&&nestedId!==id) throw new InputError('Transaction not found.',404)
  const previous=await getEntry(c.env.DB,id)
  if(previous.kind!=='transaction') throw new InputError('Transaction not found.',404)
  const categoryKey='entry[entryable_attributes][category_id]'
  const category=Object.hasOwn(data,categoryKey)?data[categoryKey]:data.category_id
  const excluded=Object.hasOwn(data,'entry[excluded]')?data['entry[excluded]']:data.excluded
  const saved=await saveTransaction(c.env.DB,{
    ...(category!==undefined?{category_id:category}:{}),
    ...(excluded!==undefined?{excluded:excluded==='1'||excluded==='true'}:{}),
  },id)
  const prompt=await categoryRulePrompt(c,saved,previous.category_id,typeof category==='string'&&category?category:null)
  if(prompt) return prompt
  return redirect(c,`/transactions/${id}`,'Category updated')
})
transactionRoutes.get('/transactions/:id', async (c) => {
  const [data, options, todayDate] = await Promise.all([transactionDetail(c.env.DB, c.req.param('id')), choices(c.env.DB),familyToday(c.env.DB)])
  if (data.transfer_id || data.kind !== 'transaction') return redirect(c, entryUrl(data))
  const currentMerchant=data.merchant_id&&!options.merchants.some((merchant)=>merchant.id===data.merchant_id)
    ? await first<Merchant>(c.env.DB,'SELECT * FROM merchants WHERE id=?',data.merchant_id)
    : undefined
  const merchantChoices=currentMerchant?[currentMerchant,...options.merchants]:options.merchants
  const tags = JSON.parse(data.tags_json) as Tag[]
  return render(c, data.name, <Dialog title={data.name} subtitle={flowMoney(data.amount, data.currency)} variant="drawer">
    <div class="space-y-4"><TurboFrame id="category_dropdown" source={`/category/dropdown?category_id=${data.category_id ?? ''}&transaction_id=${data.id}`} loading="lazy">
      <Panel><p class="text-sm text-secondary">Loading category actions…</p></Panel></TurboFrame>
      <TransactionShow entry={data} {...options} merchants={merchantChoices} selectedTags={tags.map((tag) => tag.id)} todayDate={todayDate} /></div>
  </Dialog>, 200, { frame: 'drawer' })
})
transactionRoutes.on(['PUT','PATCH','POST'], '/transactions/:id', async (c) => {
  const data = await form(c)
  if (data._method === 'delete') {
    await deleteEntry(c.env.DB, c.req.param('id'))
    return redirect(c, '/transactions', 'Transaction deleted')
  }
  const previous=await getEntry(c.env.DB,c.req.param('id'))
  const normalized:Record<string,string|string[]|undefined>={...data,
    transaction_kind:data['entry[entryable_attributes][kind]']??data.transaction_kind_default??data.transaction_kind,
    excluded:data.excluded??data.excluded_default,
    tag_ids:Object.hasOwn(data,'tag_ids')?data.tag_ids:data.tag_ids_present==='1'?[]:undefined,
  }
  const nextCategory=typeof normalized.category_id==='string'&&normalized.category_id ? normalized.category_id : null
  const id = await saveTransaction(c.env.DB, normalized, c.req.param('id'))
  await autoMatchTransfer(c.env.DB,id)
  const prompt=await categoryRulePrompt(c,id,previous.category_id,nextCategory)
  if(prompt) return prompt
  return redirect(c, backPath(c, `/accounts/${previous.account_id}`), 'Transaction updated')
})
transactionRoutes.delete('/transactions/:id', async (c) => {
  await deleteEntry(c.env.DB, c.req.param('id'))
  return redirect(c, '/transactions', 'Transaction deleted')
})
transactionRoutes.post('/transactions/:id/delete', async (c) => {
  await deleteEntry(c.env.DB, c.req.param('id'))
  return redirect(c, '/transactions')
})

