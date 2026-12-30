import test from 'node:test'
import assert from 'node:assert/strict'
import {
  describeGatewayFailure,
  describeStoredFailure,
  failureMetadataFromPayment,
} from '../src/payments/failureReasons.js'

test('Razorpay failures are stored with reason, source, step, and method', () => {
  const meta = failureMetadataFromPayment({
    id: 'pay_1', method: 'upi', bank: null, wallet: null,
    error_code: 'BAD_REQUEST_ERROR', error_reason: 'insufficient_funds',
    error_description: 'Payment failed due to insufficient balance', error_source: 'customer', error_step: 'payment_authorization',
  })
  assert.deepEqual(meta, {
    failure_reason: 'Payment failed due to insufficient balance',
    failure_code: 'BAD_REQUEST_ERROR',
    failure_reason_code: 'insufficient_funds',
    failure_source: 'customer',
    failure_step: 'payment_authorization',
    failure_method: 'upi',
    failure_bank: null,
    failure_payment_id: 'pay_1',
  })

  const described = describeStoredFailure(meta)
  assert.equal(described.title, 'Insufficient funds')
  assert.equal(described.sourceLabel, 'Payer')
  assert.equal(described.step, 'Payment authorization')
  assert.ok(described.nextStep)
})

test('unknown reason codes and legacy description-only rows still explain the failure', () => {
  assert.equal(describeGatewayFailure({ reason: 'brand_new_reason' }).title, 'Brand new reason')
  const legacy = describeStoredFailure({ failure_reason: 'Card declined by issuer' })
  assert.equal(legacy.title, 'Payment failed')
  assert.equal(legacy.detail, 'Card declined by issuer')
})

test('swept checkouts, rejected withdrawals, and unrecorded failures get their own explanation', () => {
  assert.equal(describeStoredFailure({ stale_swept_at: '2026-12-30' }).category, 'abandoned')
  assert.equal(describeStoredFailure({ stale_recovered_at: '2026-12-30' }).title, 'Checkout abandoned')
  const rejected = describeStoredFailure(null, { kind: 'withdrawal', adminNote: 'Bank details mismatch' })
  assert.deepEqual([rejected.title, rejected.detail], ['Rejected by admin', 'Bank details mismatch'])
  assert.equal(describeStoredFailure({}).category, 'unknown')
})
