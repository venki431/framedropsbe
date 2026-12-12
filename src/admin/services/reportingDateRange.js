const DAY_MS = 24 * 60 * 60 * 1000
const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/
const REPORTING_OFFSET = '+05:30'

function assertDateOnly(value, label) {
  if (!DATE_ONLY_RE.test(value)) return null
  const parsed = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    const err = new Error(`Invalid ${label} date`)
    err.status = 400
    throw err
  }
  return value
}

function addCalendarDays(value, days) {
  const date = new Date(`${value}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

function parseStart(value) {
  if (typeof value === 'string') {
    const dateOnly = assertDateOnly(value, 'start')
    if (dateOnly) return new Date(`${dateOnly}T00:00:00${REPORTING_OFFSET}`)
  }
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    const err = new Error('Invalid start date')
    err.status = 400
    throw err
  }
  return parsed
}

function parseEndExclusive(value) {
  if (typeof value === 'string') {
    const dateOnly = assertDateOnly(value, 'end')
    if (dateOnly) {
      return new Date(`${addCalendarDays(dateOnly, 1)}T00:00:00${REPORTING_OFFSET}`)
    }
  }
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) {
    const err = new Error('Invalid end date')
    err.status = 400
    throw err
  }
  return new Date(parsed.getTime() + 1)
}

export function resolveReportingDateRange(fromValue, toValue, now = new Date()) {
  const toExclusive = toValue
    ? parseEndExclusive(toValue)
    : new Date(now.getTime() + 1)
  const from = fromValue
    ? parseStart(fromValue)
    : new Date(toExclusive.getTime() - 90 * DAY_MS)

  if (from >= toExclusive) {
    const err = new Error('The start date must be on or before the end date')
    err.status = 400
    throw err
  }
  return { from, toExclusive }
}

export function previousReportingDateRange({ from, toExclusive }) {
  const duration = toExclusive.getTime() - from.getTime()
  return {
    from: new Date(from.getTime() - duration),
    toExclusive: new Date(from.getTime()),
  }
}
