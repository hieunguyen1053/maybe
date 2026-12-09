import { sql } from './application_record'

export function recordEnrichments(db:D1Database,source:'rule'|'ai',type:'Entry'|'Transaction',attribute:string,
  select:string,bindings:readonly (string|number|null)[]) {
  const now = new Date().toISOString()
  return sql(db,`INSERT INTO data_enrichments(enrichable_type,enrichable_id,source,attribute_name,value,created_at,updated_at)
    SELECT ?,target.id,?,?,target.value,?,? FROM (${select}) target WHERE target.id IS NOT NULL AND target.value IS NOT NULL
    ON CONFLICT(enrichable_id,enrichable_type,source,attribute_name) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`,
  type,source,attribute,now,now,...bindings)
}
