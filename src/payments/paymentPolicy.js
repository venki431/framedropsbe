/**
 * Server-side payment policy shared by both Razorpay flows (security plan
 * F-05 / F-06 / F-08).
 */

// The product only sells in INR. Currency is never taken from the client.
export const PAYMENT_CURRENCY = 'INR'

export function isExpectedCurrency(currency) {
  return typeof currency === 'string' && currency.toUpperCase() === PAYMENT_CURRENCY
}

// A gateway-confirmed capture may settle a row that a `payment.failed`
// event (an earlier attempt on the same order) or the stale sweeper had
// already marked failed — otherwise the customer is charged but nothing
// unlocks. `success` / `refunded` rows are never touched.
export const CAPTURE_SETTLEABLE_STATUSES = ['pending', 'failed']

/**
 * Validate an authoritative Razorpay payment entity against what we
 * expect to have been charged. Returns an error string or null.
 */
export function checkCapturedPayment(payment, { orderId, amount }) {
  if (!payment || typeof payment !== 'object') return 'Missing payment entity'
  if (payment.status !== 'captured') return `Payment is not captured (status=${payment.status})`
  if (orderId && payment.order_id !== orderId) return 'Payment does not belong to the referenced order'
  if (!Number.isInteger(Number(payment.amount)) || Number(payment.amount) !== Number(amount)) {
    return `Captured amount (${payment.amount}) does not match expected (${amount})`
  }
  if (!isExpectedCurrency(payment.currency)) {
    return `Captured currency (${payment.currency}) does not match expected (${PAYMENT_CURRENCY})`
  }
  return null
}
