import test from 'node:test'
import assert from 'node:assert/strict'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'platform-dues-admin-test-secret'

const { priceDueGroupPaise, outstandingDuesCtes } = await import('../src/repositories/platformDue.repository.js')
const { calculateGalleryPricing } = await import('../src/services/gallery-pricing.service.js')
const { getPricingTiers } = await import('../src/config/pricing.js')
const duesService = await import('../src/admin/services/platformDues.service.js')

test('outstanding group pricing matches the photographer settle-modal pricing', () => {
  for (const images of [0, 1, 999, 1000, 1001, 2000, 2001, 3000]) {
    assert.equal(priceDueGroupPaise(images), calculateGalleryPricing(images).pricePaise, `images=${images}`)
  }
  assert.equal(priceDueGroupPaise(999999), getPricingTiers().at(-1).price * 100, 'capped at the top tier')
})

test('outstanding CTEs bind the configured pricing tiers as parameters', () => {
  const params = ['existing']
  const sql = outstandingDuesCtes(params)
  const tiers = getPricingTiers()
  assert.deepEqual(params.slice(1, 3), [tiers.map(t => t.max), tiers.map(t => t.price)])
  assert.match(sql, /unnest\(\$2::int\[\], \$3::int\[\]\)/)
  assert.match(sql, /due_user_outstanding AS/)
})

test('dues list rejects unknown filters and sort keys before querying', async () => {
  for (const raw of [
    { status: 'overpaid' },
    { dueStatus: 'late' },
    { sortBy: 'amount; DROP TABLE users' },
    { sortDir: 'sideways' },
    { userId: 'not-a-uuid' },
    { dateField: 'created', from: '2026-12-31', to: '2026-12-01' },
  ]) {
    const result = await duesService.listDues(raw)
    assert.equal(result.status, 400, JSON.stringify(raw))
  }
  for (const raw of [{ status: 'unpaid' }, { sortBy: 'amount' }, { dueStatus: 'late' }]) {
    assert.equal((await duesService.listPhotographerDues(raw)).status, 400, JSON.stringify(raw))
  }
  assert.equal((await duesService.getUserDues('nope')).status, 400)
  assert.equal((await duesService.waiveDue('nope', { id: 'admin' })).status, 400)
})
