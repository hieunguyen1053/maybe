import type { Bindings } from '../../../config/worker_types'
import { Money } from '../../../lib/money'
import { rows, sql } from '../application_record'
import { recordEnrichments } from '../data_enrichment'
import { enrich, type Enrichment } from '../provider/openai'

export type EnrichmentJob = {id:string;ref:string;payload:string|null;lease:number}
type Field = 'category'|'merchant'
type Subject = { id:string; amount:string; name:string; merchant:string|null }

export const ownsJob = "EXISTS(SELECT 1 FROM jobs WHERE id=? AND state='running' AND lease=?)"

function enrichmentTarget(field:Field) {
  return `${field}_id IS NULL AND ${field}_locked=0`
}

export function enrichmentTargetById(field:Field) {
  return `transaction_id=? AND kind IN ('transaction','transfer')
    AND account_id IN (SELECT id FROM accounts WHERE family_id=?) AND ${enrichmentTarget(field)} AND ${ownsJob}`
}

export function recordAiMatch(db:D1Database,field:Field,lookup:string,lookupBindings:(string|null)[],
  targetBindings:readonly [string,string,string,number]) {
  return recordEnrichments(db,'ai','Transaction',`${field}_id`,
    `SELECT transaction_id AS id,(SELECT json_quote(id) FROM (${lookup})) AS value FROM entries WHERE ${enrichmentTargetById(field)}`,
    [...lookupBindings,...targetBindings])
}

export function entryClassification(amount:string) {
  return amount.startsWith('-') ? 'income' as const : 'expense' as const
}

export async function enrichTransactions(
  env:Bindings, job:EnrichmentJob, field:Field,
  candidates: Parameters<typeof enrich>[2]['candidates'],
  statements: (subjects:Subject[],answers:Map<string,Enrichment>)=>D1PreparedStatement[],
) {
  if (!env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY chưa được kết nối.')
  const db = env.DB
  const subjects = await rows<Subject>(db,`SELECT entries.transaction_id AS id,entries.name,entries.amount,
    (SELECT name FROM merchants WHERE id=entries.merchant_id) AS merchant FROM entries
    WHERE transaction_id IN (SELECT value FROM json_each(?)) AND kind IN ('transaction','transfer')
    AND account_id IN (SELECT id FROM accounts WHERE family_id=?) AND ${enrichmentTarget(field)} AND ${ownsJob}
    ORDER BY transaction_id`,job.payload,job.ref,job.id,job.lease)
  let changes:D1PreparedStatement[] = []
  if (subjects.length) {
    const entries = subjects.map(({id,amount,name,merchant})=>({id, amount:new Money(amount).abs().toFixed(),
      classification:entryClassification(amount), description:name.replace(/\b\d{7,}\b/g,'[redacted]'), merchant}))
    let answers:Enrichment[]|undefined
    try {
      answers = await enrich(env,field,{entries,candidates})
    } catch (error) {
      console.warn('Transaction enrichment provider failed',{kind:field,id:job.id,error:error instanceof Error?error.name:'unknown'})
    }
    if (answers) changes = statements(subjects,new Map(answers.map((answer)=>[answer.id,answer])))
  }
  if (changes.length) changes.unshift(sql(db,`UPDATE ledger_revision SET revision=revision+1 WHERE id=1 AND ${ownsJob}`,job.id,job.lease))
  changes.push(sql(db,"UPDATE jobs SET state='complete',lease=0 WHERE id=? AND state='running' AND lease=?",job.id,job.lease))
  await db.batch(changes)
}
