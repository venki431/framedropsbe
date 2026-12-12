import test from 'node:test'
import assert from 'node:assert/strict'
import { recordReceived } from '../src/payments/webhook.repository.js'

function memoryWebhookDb() {
  const rows = new Map()
  let nextId = 1

  async function query(text, params) {
    if (text.startsWith('INSERT INTO webhook_events')) {
      const [provider, eventId, eventType, payload, signature] = params
      const key = `${provider}:${eventId}`
      if (eventId && rows.has(key)) {
        const err = new Error('duplicate webhook event')
        err.code = '23505'
        throw err
      }
      const row = {
        id: `row-${nextId++}`,
        provider,
        event_id: eventId,
        event_type: eventType,
        payload,
        signature,
        status: 'received',
      }
      if (eventId) rows.set(key, row)
      return { rows: [{ ...row }] }
    }

    if (text.startsWith('SELECT * FROM webhook_events')) {
      const row = rows.get(`${params[0]}:${params[1]}`)
      return { rows: row ? [{ ...row }] : [] }
    }

    if (text.includes("WHERE id = $1 AND status = 'failed'")) {
      const row = Array.from(rows.values()).find((event) => event.id === params[0])
      if (!row || row.status !== 'failed') return { rows: [] }
      row.status = 'received'
      row.processed_at = null
      row.error_message = null
      return { rows: [{ ...row }] }
    }

    throw new Error(`Unexpected SQL in webhook test: ${text}`)
  }

  return { query, rows }
}

function event(eventId = 'evt-1') {
  return {
    provider: 'razorpay',
    eventId,
    eventType: 'payment.captured',
    payload: { event: 'payment.captured' },
    signature: 'signed',
  }
}

test('new events are recorded and in-flight duplicates are acknowledged', async () => {
  const db = memoryWebhookDb()
  const first = await recordReceived(event(), db.query)
  const duplicate = await recordReceived(event(), db.query)

  assert.equal(first.duplicate, false)
  assert.equal(first.row.status, 'received')
  assert.equal(duplicate.duplicate, true)
})

test('a failed event is reclaimed once for retry and a processed event stays a duplicate', async () => {
  const db = memoryWebhookDb()
  const first = await recordReceived(event(), db.query)
  const row = db.rows.get('razorpay:evt-1')
  row.status = 'failed'
  row.error_message = 'temporary failure'

  const retry = await recordReceived(event(), db.query)
  assert.equal(retry.duplicate, false)
  assert.equal(retry.retry, true)
  assert.equal(retry.row.status, 'received')
  assert.equal(retry.row.error_message, null)

  db.rows.get('razorpay:evt-1').status = 'processed'
  const duplicate = await recordReceived(event(), db.query)
  assert.equal(duplicate.duplicate, true)
  assert.equal(duplicate.retry, undefined)
  assert.equal(first.row.id, retry.row.id)
})

test('concurrent retries of a failed event have exactly one claimant', async () => {
  const db = memoryWebhookDb()
  await recordReceived(event(), db.query)
  db.rows.get('razorpay:evt-1').status = 'failed'

  const results = await Promise.all([
    recordReceived(event(), db.query),
    recordReceived(event(), db.query),
  ])

  assert.equal(results.filter((result) => result.retry).length, 1)
  assert.equal(results.filter((result) => result.duplicate).length, 1)
})
