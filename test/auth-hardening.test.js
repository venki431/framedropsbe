import test from 'node:test'
import assert from 'node:assert/strict'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'auth-hardening-test-secret'

const { boundedUrl } = await import('../src/services/auth.service.js')
const { verifyTurnstile } = await import('../src/middleware/turnstile.js')

test('profile image URLs must be absolute https links without credentials', () => {
  assert.equal(boundedUrl('https://cdn.example.test/users/u/misc/a.jpg'), 'https://cdn.example.test/users/u/misc/a.jpg')
  assert.equal(boundedUrl(''), null)
  assert.equal(boundedUrl(null), null)
  for (const bad of [
    'javascript:alert(1)',
    'data:image/svg+xml;base64,PHN2Zz4=',
    'http://cdn.example.test/a.jpg',
    'https://user:pass@cdn.example.test/a.jpg',
    '/relative/a.jpg',
  ]) {
    assert.throws(() => boundedUrl(bad), /URL/)
  }
})

function runTurnstile() {
  const res = {
    statusCode: null,
    status(code) { this.statusCode = code; return this },
    json() { return this },
  }
  let nextCalled = false
  return Promise.resolve(verifyTurnstile({ body: {}, headers: {} }, res, () => { nextCalled = true }))
    .then(() => ({ statusCode: res.statusCode, nextCalled }))
}

test('Turnstile fails closed in production when the secret is missing', async (t) => {
  const saved = { ...process.env }
  t.after(() => { process.env = saved })
  delete process.env.TURNSTILE_SECRET

  process.env.NODE_ENV = 'production'
  delete process.env.TURNSTILE_DISABLED
  assert.deepEqual(await runTurnstile(), { statusCode: 503, nextCalled: false })

  process.env.TURNSTILE_DISABLED = 'true'
  assert.deepEqual(await runTurnstile(), { statusCode: null, nextCalled: true })

  process.env.NODE_ENV = 'development'
  delete process.env.TURNSTILE_DISABLED
  assert.deepEqual(await runTurnstile(), { statusCode: null, nextCalled: true })
})
