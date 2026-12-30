import test from 'node:test'
import assert from 'node:assert/strict'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'access-code-test-secret'
delete process.env.ACCESS_CODE_SECRET

const {
  generateAccessCode,
  hashAccessCode,
  encryptAccessCode,
  decryptAccessCode,
  ACCESS_CODE_REGEX,
  readStoredAccessCode,
} = await import('../src/utils/accessCode.js')

test('stored access-code material never contains the plaintext code', () => {
  const code = generateAccessCode()
  assert.match(code, ACCESS_CODE_REGEX)

  const hash = hashAccessCode('share-1', code)
  const enc = encryptAccessCode(code)
  assert.ok(!hash.includes(code))
  assert.ok(!enc.includes(code))
  assert.equal(decryptAccessCode(enc), code)
})

test('verifiers are share-bound and case-insensitive', () => {
  assert.equal(hashAccessCode('share-1', 'abc234'), hashAccessCode('share-1', ' ABC234 '))
  assert.notEqual(hashAccessCode('share-1', 'ABC234'), hashAccessCode('share-2', 'ABC234'))
})

test('tampered or foreign ciphertext does not decrypt', () => {
  const enc = encryptAccessCode('ABC234')
  const parts = enc.split('.')
  parts[3] = Buffer.from('ZZZZZZ').toString('base64url')
  assert.equal(decryptAccessCode(parts.join('.')), null)
  assert.equal(decryptAccessCode('not-a-ciphertext'), null)
  assert.equal(decryptAccessCode(null), null)
})

test('stored values read back for both legacy plaintext and encrypted rows', () => {
  assert.equal(readStoredAccessCode('ABC234'), 'ABC234')
  assert.equal(readStoredAccessCode(encryptAccessCode('XYZ789')), 'XYZ789')
  assert.equal(readStoredAccessCode(null), null)
})
