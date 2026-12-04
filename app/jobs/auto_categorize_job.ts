import type { Bindings } from '../../config/worker_types'
import { rows, sql } from '../models/application_record'
import { enrichTransactions, enrichmentTargetById, recordAiMatch, type EnrichmentJob } from '../models/family/transaction_enrichment'
import type { Category } from '../models/ledger'

export async function autoCategorizeJob(env:Bindings,job:EnrichmentJob) {
  const db = env.DB
  const categories = await rows<Pick<Category,'id'|'name'|'parent_id'|'classification'>>(db,
    'SELECT id,name,parent_id,classification FROM categories WHERE family_id=? ORDER BY id',job.ref)
  const candidates = categories.map((category)=>({...category,is_subcategory:category.parent_id!==null}))
  return enrichTransactions(env,job,'category',candidates,(subjects,answers)=>{
    const lookup = 'SELECT id FROM categories WHERE id=? AND family_id=?'
    const now = new Date().toISOString()
    return subjects.flatMap((subject)=>{
      const value = answers.get(subject.id)?.value
      const category = categories.find((item)=>item.name===value)
      const candidate = [category?.id??null,job.ref]
      const bindings = [subject.id,job.ref,job.id,job.lease] as const
      return [
        ...(category?[recordAiMatch(db,'category',lookup,candidate,bindings)]:[]),
        sql(db,`UPDATE entries SET category_id=(${lookup}),category_locked=1,updated_at=? WHERE ${enrichmentTargetById('category')}`,
          ...candidate,now,...bindings),
      ]
    })
  })
}
