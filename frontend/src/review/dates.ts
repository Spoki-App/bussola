const DATE_TIME = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function formatDateTime(value: string): string {
  return DATE_TIME.format(new Date(value))
}

export function formatTime(timestamp: number): string {
  return TIME.format(timestamp)
}
