import test from 'node:test'
import assert from 'node:assert/strict'
import { checkCapturedPayment } from '../src/payments/paymentPolicy.js'
import { updateStatus as updateTransactionStatus } from '../src/payments/payment.repository.js'
import { updateStatus as updateClientPaymentStatus } from '../src/clientPayments/clientPayment.repository.js'

const captured = { status: 'captured', order_id: 'order_1', amount: 9900, currency: 'INR' }

test('capture check requires captured status, matching order, amount, and INR', () => {
  assert.equal(checkCapturedPayment(captured, { orderId: 'order_1', amount: 9900 }), null)

  const mismatches = [
    { ...captured, status: 'authorized' },
    { ...captured, order_id: 'order_2' },
    { ...captured, amount: 100 },
    { ...captured, currency: 'USD' },
    { ...captured, currency: undefined },
    null,
  ]
  for (const payment of mismatches) {
    assert.ok(checkCapturedPayment(payment, { orderId: 'order_1', amount: 9900 }))
  }
})

function recordingExecutor() {
  const calls = []
  return {
    calls,
    query: async (sql, params) => { calls.push({ sql, params }); return { rows: [{ id: 'row-1' }] } },
  }
}

test('status updates stay pending-only by default and can settle failed rows when asked', async () => {
  for (const updateStatus of [updateTransactionStatus, updateClientPaymentStatus]) {
    const db = recordingExecutor()
    await updateStatus('row-1', { status: 'failed' }, db)
    await updateStatus('row-1', { status: 'success', razorpayPaymentId: 'pay_1' }, db, {
      fromStatuses: ['pending', 'failed'],
    })

    const [defaultCall, settleCall] = db.calls
    assert.match(defaultCall.sql, /status = ANY\(\$3::text\[\]\)/)
    assert.deepEqual(defaultCall.params.at(-1), ['pending'])
    assert.match(settleCall.sql, /status = ANY\(\$4::text\[\]\)/)
    assert.deepEqual(settleCall.params.at(-1), ['pending', 'failed'])
  }
})
