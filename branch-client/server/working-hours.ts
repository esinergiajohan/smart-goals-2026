export interface WorkingHours {
  from: number
  to: number
  days: number[]
  timeZone: string
}

export const isWithinWorkingHours = ({ from, to, days, timeZone }: WorkingHours, date = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hour12: false, weekday: 'short' }).formatToParts(date)
  const hour = Number(parts.find((part) => part.type === 'hour')?.value) % 24
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.find((part) => part.type === 'weekday')?.value ?? '')
  return days.includes(weekday) && hour >= from && hour < to
}
