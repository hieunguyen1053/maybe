import { InputError, sql } from '../models/application_record'

type ImportJobClaim = {id:string;lease:number;cursor:string;attempts:number}

export async function importJobBatch(db:D1Database,job:ImportJobClaim,statements:D1PreparedStatement[]) {
  const [, ...results] = await db.batch([
    sql(db,'INSERT INTO import_job_claims(id,lease,cursor,attempts) VALUES (?,?,?,?)',
      job.id,job.lease,job.cursor,job.attempts),
    ...statements,
  ])
  return results
}

export function lostImportClaim(error:unknown) {
  return error instanceof Error && !(error instanceof InputError) && error.message.includes('Import job lost its claim')
}
