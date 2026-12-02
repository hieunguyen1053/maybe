import { transactionCalendarDayId } from '../../models/transaction/calendar'
import { backPath, noticePath, type AppContext } from '../application_controller'

export function redirectToTransactionCalendar(c: AppContext, message?: string) {
  const previous = backPath(c, '/')
  const url = new URL(previous, c.req.url)
  if (url.pathname !== '/transactions' || url.searchParams.get('view') !== 'calendar') return

  const destination = noticePath(previous, message) + '#' + transactionCalendarDayId
  const stream = 'text/vnd.turbo-stream.html'
  if (c.req.header('Turbo-Frame') === 'drawer' && c.req.header('Accept')?.includes(stream)) {
    return c.html(<turbo-stream action="redirect" target={destination}><template></template></turbo-stream>, 200,
      { 'Content-Type': stream + '; charset=UTF-8', Vary: 'Accept, Turbo-Frame' })
  }
  return c.redirect(destination, 303)
}
