import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'
import { familyToday, InputError, rows } from '../../models/application_record'
import { bulkTransactions, type Category, type Merchant, type Tag } from '../../models/ledger'
import { BulkUpdateDrawer } from '../../views/transactions/bulk_updates/new'
import { backPath, form, redirect } from '../application_controller'
import { redirectToTransactionCalendar } from './calendar_navigation'

export const bulkUpdateRoutes = new Hono<Environment>()

bulkUpdateRoutes.get('/transactions/bulk_update/new', async (c) => {
  const db = c.env.DB
  const family = '(SELECT family_id FROM family_preferences WHERE id=1)'
  const [today, categories, merchants, tags] = await Promise.all([
    familyToday(db),
    rows<Category>(db, `SELECT * FROM categories WHERE family_id=${family} ORDER BY name COLLATE NOCASE`),
    rows<Merchant>(db, `SELECT * FROM merchants WHERE family_id=${family} AND type='FamilyMerchant' ORDER BY name COLLATE NOCASE`),
    rows<Tag>(db, `SELECT * FROM tags WHERE family_id=${family} ORDER BY name COLLATE NOCASE`),
  ])
  c.header('Cache-Control','no-store')
  return c.html(<BulkUpdateDrawer today={today} categories={categories} merchants={merchants} tags={tags} />)
})

bulkUpdateRoutes.post('/transactions/bulk_update', async (c) => {
  const data = await form(c)
  if (!Object.keys(data).some((name) => name.startsWith('bulk_update['))) throw new InputError('Bulk update parameters are required.', 400)
  const count = await bulkTransactions(c.env.DB, {
    ids:data['bulk_update[entry_ids][]'], action:'update', date:data['bulk_update[date]'], notes:data['bulk_update[notes]'],
    category_id:data['bulk_update[category_id]'], merchant_id:data['bulk_update[merchant_id]'], tag_ids:data['bulk_update[tag_ids][]'],
  })
  const message = `${count} transactions updated`
  return redirectToTransactionCalendar(c, message) ?? redirect(c, backPath(c, '/transactions'), message)
})
