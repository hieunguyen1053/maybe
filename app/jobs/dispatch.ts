import type { Bindings, JobMessage } from '../../config/worker_types'

export type JobQueue = Pick<Bindings['JOBS'],'send'>

export async function dispatchJob(queue:JobQueue,id:JobMessage['id']) {
  try {
    await queue.send({id})
  } catch {
    // The pending D1 job remains available for the next scheduled delivery.
    console.warn('Queue unavailable; scheduled dispatch will retry', {job:id})
  }
}
