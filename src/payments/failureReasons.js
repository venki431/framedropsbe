/**
 * Human-readable payment failure reasons.
 *
 * Razorpay reports failures with `error_reason` (machine code, e.g.
 * `insufficient_funds`), `error_source` (customer / bank / business /
 * gateway / razorpay / internal), `error_step` and a free-text
 * `error_description`. Admin screens show a plain-language title plus what
 * should happen next. Codes not listed fall back to the humanised code and
 * Razorpay's own description.
 *
 * Reference: https://razorpay.com/docs/errors/payments/list
 */

const REASONS = {
  insufficient_funds:        ['Insufficient funds', 'The payer’s account or card did not have enough balance.', 'Retry with another card, account, or UPI app.'],
  payment_cancelled:         ['Cancelled by payer', 'The payer closed or cancelled the payment before completing it.', 'Ask the payer to retry the checkout.'],
  payment_timed_out:         ['Payment timed out', 'The payer did not complete the payment in time, or the bank did not respond.', 'Ask the payer to retry and finish within the time limit.'],
  authentication_failed:     ['Authentication failed', '3-D Secure / OTP authentication failed or was abandoned on the bank page.', 'Retry and complete the bank authentication step.'],
  incorrect_otp:             ['Wrong OTP', 'The payer entered an incorrect OTP.', 'Retry and enter the correct OTP.'],
  otp_expired:               ['OTP expired', 'The OTP expired before it was entered.', 'Retry and request a new OTP.'],
  otp_attempts_exceeded:     ['Too many OTP attempts', 'The payer exceeded the allowed OTP attempts.', 'Wait and retry later.'],
  incorrect_pin:             ['Wrong PIN', 'The payer entered an incorrect PIN.', 'Retry with the correct PIN.'],
  incorrect_atm_pin:         ['Wrong ATM PIN', 'The payer entered an incorrect ATM PIN.', 'Retry with the correct ATM PIN.'],
  pin_attempts_exceeded:     ['Too many PIN attempts', 'The payer exceeded the allowed PIN attempts.', 'Wait and retry later.'],
  incorrect_cvv:             ['Wrong CVV', 'The payer entered an incorrect CVV.', 'Retry with the correct CVV.'],
  incorrect_card_details:    ['Wrong card details', 'The card details entered were incorrect.', 'Retry with the correct card details.'],
  incorrect_card_expiry_date:['Wrong card expiry date', 'The card expiry date entered was incorrect.', 'Retry with the correct expiry date.'],
  card_expired:              ['Card expired', 'The card used has expired.', 'Retry with a valid card.'],
  card_number_invalid:       ['Invalid card number', 'The card number is invalid.', 'Retry with a valid card number.'],
  card_declined:             ['Card declined', 'The issuing bank declined the card.', 'Retry with another card or method.'],
  debit_instrument_blocked:  ['Card or account blocked', 'The card/account is blocked by the issuer or the payer.', 'Retry with a different card or method.'],
  transaction_limit_exceeded:['Card limit exceeded', 'The payment is above the card’s credit/debit limit.', 'Retry with another card or method.'],
  transaction_daily_limit_exceeded: ['Daily limit exceeded', 'The payer reached the daily transaction limit on this instrument.', 'Retry with another instrument or after 24 hours.'],
  transaction_frequency_limit_exceeded: ['UPI frequency limit reached', 'The payer exhausted the daily number of UPI transactions.', 'Retry with another payment method.'],
  international_transaction_not_allowed: ['International card not allowed', 'International transactions are not enabled for this card or account.', 'Retry with a domestic payment method.'],
  invalid_vpa:               ['Invalid UPI ID', 'The UPI ID entered is incorrect.', 'Retry with the correct UPI ID.'],
  transaction_on_vpa_restricted: ['UPI ID blocked', 'The payer’s UPI ID is blocked by their UPI app.', 'Retry with another UPI ID.'],
  authorisation_declined_by_psp: ['Declined by UPI app', 'The payer’s UPI app rejected the request.', 'Retry, or use another UPI app.'],
  upi_app_technical_error:   ['UPI app error', 'The payer’s UPI app had a technical error.', 'Retry, or use another UPI app.'],
  user_not_registered_for_netbanking: ['Netbanking not enabled', 'The payer’s account is not registered for netbanking.', 'Retry with another method.'],
  bank_technical_error:      ['Bank technical error', 'The payer’s bank had a technical problem.', 'Retry later or use another bank/method.'],
  bank_not_available:        ['Bank unavailable', 'The payer’s bank was down.', 'Retry later.'],
  bank_cutoff_in_progress:   ['Bank cut-off in progress', 'The bank was running its periodic cut-off.', 'Retry later.'],
  payment_risk_check_failed: ['Blocked by risk check', 'The payment was declined by a Razorpay, gateway, or bank risk check.', 'Retry with a different card or method.'],
  payment_failed:            ['Payment failed at bank', 'The bank or wallet gateway failed the payment without a specific reason.', 'Retry with a different method.'],
  payment_method_not_enabled:['Payment method not enabled', 'The chosen method is not enabled on the Razorpay account.', 'Enable the method in Razorpay or ask the payer to use another.'],
  server_error:              ['Razorpay server error', 'A technical error occurred at Razorpay.', 'Retry later; contact Razorpay if it persists.'],
  order_already_paid:        ['Order already paid', 'Another payment on this order had already succeeded.', 'No action — check for a duplicate charge.'],
}

const SOURCE_LABELS = {
  customer: 'Payer',
  bank: 'Payer’s bank',
  issuer: 'Card issuer',
  gateway: 'Payment gateway',
  business: 'Integration (our request)',
  razorpay: 'Razorpay',
  internal: 'Razorpay',
}

function humanize(code) {
  return String(code).replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
}

/**
 * Describe a gateway failure. Returns null when nothing is known.
 * `f` uses Razorpay field semantics: { reason, code, description, source, step, method, bank }.
 */
export function describeGatewayFailure(f = {}) {
  if (!f.reason && !f.description && !f.code) return null
  const known = f.reason ? REASONS[f.reason] : null
  return {
    category: 'gateway',
    title: known ? known[0] : (f.reason ? humanize(f.reason) : 'Payment failed'),
    detail: known ? known[1] : (f.description || null),
    nextStep: known ? known[2] : null,
    gatewayMessage: f.description || null,
    reasonCode: f.reason || null,
    errorCode: f.code || null,
    source: f.source || null,
    sourceLabel: f.source ? (SOURCE_LABELS[f.source] || humanize(f.source)) : null,
    step: f.step ? humanize(f.step) : null,
    method: f.method || null,
    bank: f.bank || null,
  }
}

/** Structured failure fields to persist from a Razorpay payment entity. */
export function failureMetadataFromPayment(payment = {}) {
  return {
    failure_reason: payment.error_description || null,
    failure_code: payment.error_code || null,
    failure_reason_code: payment.error_reason || null,
    failure_source: payment.error_source || null,
    failure_step: payment.error_step || null,
    failure_method: payment.method || null,
    failure_bank: payment.bank || payment.wallet || null,
    failure_payment_id: payment.id || null,
  }
}

/**
 * Explain why a stored payment row is failed, using whatever the row's
 * metadata recorded. `kind` is 'razorpay' (transactions / client_payments)
 * or 'withdrawal'.
 */
export function describeStoredFailure(metadata, { kind = 'razorpay', adminNote = null } = {}) {
  const m = metadata && typeof metadata === 'object' ? metadata : {}

  if (kind === 'withdrawal') {
    return {
      category: 'rejected',
      title: 'Rejected by admin',
      detail: adminNote || 'The withdrawal request was rejected and funds were returned to the wallet.',
      nextStep: null,
    }
  }

  const gateway = describeGatewayFailure({
    reason: m.failure_reason_code,
    code: m.failure_code,
    description: m.failure_reason || m.error,
    source: m.failure_source,
    step: m.failure_step,
    method: m.failure_method,
    bank: m.failure_bank,
  })
  if (gateway) return gateway

  if (m.stale_swept_at || m.stale_recovered_at) {
    return {
      category: 'abandoned',
      title: 'Checkout abandoned',
      detail: 'No payment was completed before the checkout expired (the payer closed the window or never paid). It was closed automatically.',
      nextStep: 'Open the Razorpay attempts below to see if any attempt was made.',
      closedAt: m.stale_swept_at || m.stale_recovered_at,
    }
  }

  return {
    category: 'unknown',
    title: 'Reason not recorded',
    detail: 'Razorpay did not send a failure reason for this payment (or it failed before this was tracked).',
    nextStep: 'Open the Razorpay attempts below for the gateway’s record.',
  }
}
