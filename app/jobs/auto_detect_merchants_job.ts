import type { Bindings } from '../../config/worker_types'
import { rows, sql } from '../models/application_record'
import { enrichTransactions, enrichmentTargetById, recordAiMatch, type EnrichmentJob } from '../models/family/transaction_enrichment'

export async function autoDetectMerchantsJob(env:Bindings,job:EnrichmentJob) {
  const db = env.DB
  const candidates = await rows<{id:string;name:string}>(db,
    "SELECT id,name FROM merchants WHERE family_id=? AND type='FamilyMerchant' ORDER BY id",job.ref)
  return enrichTransactions(env,job,'merchant',candidates,(subjects,answers)=>{
    const target = enrichmentTargetById('merchant')
    const now = new Date().toISOString()
    const familyLookup = "SELECT id FROM merchants WHERE id=? AND family_id=? AND type='FamilyMerchant'"
    const providerMatch = "FROM merchants WHERE type='ProviderMerchant' AND source='ai' AND name=?"
    const providerLookup = `SELECT id ${providerMatch} AND website_url=?`
    const conflictingProvider = `EXISTS(SELECT 1 ${providerMatch} AND website_url IS NOT ?)`
    return subjects.flatMap((subject)=>{
      const answer = answers.get(subject.id)
      const identified = candidates.find(({name})=>name===answer?.value)
      const bindings = [subject.id,job.ref,job.id,job.lease] as const
      if (identified || !answer?.value || !answer.website) {
        const candidate = [identified?.id??null,job.ref]
        return [
          ...(identified?[recordAiMatch(db,'merchant',familyLookup,candidate,bindings)]:[]),
          sql(db,`UPDATE entries SET merchant_id=(${familyLookup}),merchant_locked=1,updated_at=? WHERE ${target}`,...candidate,now,...bindings),
        ]
      }
      const identity = [answer.value,answer.website]
      return [
        sql(db,`INSERT INTO merchants(id,name,family_id,type,source,website_url,logo_url,created_at,updated_at)
          SELECT ?,?,NULL,'ProviderMerchant','ai',?,?,?,? WHERE EXISTS(SELECT 1 FROM entries WHERE ${target})
          ON CONFLICT(source,name) WHERE type='ProviderMerchant' DO NOTHING`,crypto.randomUUID(),...identity,'https://logo.synthfinance.com/'+answer.website,now,now,...bindings),
        sql(db,`UPDATE jobs SET state='failed',lease=0,error=? WHERE id=? AND state='running' AND lease=?
          AND EXISTS(SELECT 1 FROM entries WHERE ${target}) AND ${conflictingProvider}`,
          'An AI merchant with this name already exists with a different website.',job.id,job.lease,...bindings,...identity),
        recordAiMatch(db,'merchant',providerLookup,identity,bindings),
        sql(db,`UPDATE entries SET merchant_id=(${providerLookup}),
          merchant_locked=1,updated_at=? WHERE ${target}`,...identity,now,...bindings),
      ]
    })
  })
}
