import type { CalendarSelection } from './search_params'

const monthPattern = /^(?!0000)\d{4}-(?:0[1-9]|1[0-2])$/
export const transactionCalendarDayId = 'transaction-calendar-day'

function adjacentMonth(firstDay: Date, offset: number) {
  const date = new Date(firstDay)
  date.setUTCMonth(date.getUTCMonth() + offset)
  const month = date.toISOString().slice(0, 7)
  return monthPattern.test(month) ? month : undefined
}

export function transactionCalendar(selection: CalendarSelection, today: string) {
  const todayMonth = today.slice(0, 7)
  const month = selection.month && monthPattern.test(selection.month) ? selection.month : todayMonth
  const start = `${month}-01`
  const firstDay = new Date(`${start}T00:00:00Z`)
  const lastDay = new Date(firstDay)
  lastDay.setUTCMonth(lastDay.getUTCMonth() + 1, 0)
  const end = lastDay.toISOString().slice(0, 10)
  const day = selection.day && /^\d{4}-\d{2}-\d{2}$/.test(selection.day) && selection.day >= start && selection.day <= end
    ? selection.day
    : month === todayMonth ? today : start
  const leadingDays = (firstDay.getUTCDay() + 6) % 7
  const dayCount = lastDay.getUTCDate()
  const weeks = Array.from({ length: Math.ceil((leadingDays + dayCount) / 7) }, (_, week) =>
    Array.from({ length: 7 }, (_, weekday) => {
      const number = week * 7 + weekday - leadingDays + 1
      return number >= 1 && number <= dayCount ? `${month}-${String(number).padStart(2, '0')}` : null
    }))

  return { month, day, today, start, end, weeks, previous: adjacentMonth(firstDay, -1), next: adjacentMonth(firstDay, 1) }
}
