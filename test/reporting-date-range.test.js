import test from 'node:test'
import assert from 'node:assert/strict'
import {
  previousReportingDateRange,
  resolveReportingDateRange,
} from '../src/admin/services/reportingDateRange.js'

test('date-only ranges use inclusive Asia/Kolkata calendar dates and an exclusive end', () => {
  const range = resolveReportingDateRange('2026-12-01', '2026-12-01')

  assert.equal(range.from.toISOString(), '2026-11-30T18:30:00.000Z')
  assert.equal(range.toExclusive.toISOString(), '2026-12-01T18:30:00.000Z')
})

test('the previous date range has equal duration and does not overlap', () => {
  const current = resolveReportingDateRange('2026-12-10', '2026-12-12')
  const previous = previousReportingDateRange(current)

  assert.equal(previous.toExclusive.getTime(), current.from.getTime())
  assert.equal(
    previous.toExclusive.getTime() - previous.from.getTime(),
    current.toExclusive.getTime() - current.from.getTime(),
  )
})

test('invalid and reversed calendar ranges are rejected', () => {
  assert.throws(() => resolveReportingDateRange('2026-02-30', '2026-03-01'), { status: 400 })
  assert.throws(() => resolveReportingDateRange('2026-03-02', '2026-03-01'), { status: 400 })
})
