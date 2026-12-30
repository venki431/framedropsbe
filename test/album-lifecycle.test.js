import test from 'node:test'
import assert from 'node:assert/strict'

process.env.JWT_SECRET = process.env.JWT_SECRET || 'album-lifecycle-test-secret'

const { updateAlbum } = await import('../src/services/album.service.js')
const { markExpired } = await import('../src/repositories/album.repository.js')

test('owners cannot move album expiry outside the paid extension flow', async () => {
  for (const expiresAt of ['2099-01-01T00:00:00.000Z', null]) {
    const result = await updateAlbum('album-1', 'user-1', { expiresAt })
    assert.equal(result.status, 400)
  }
})

test('expiring albums revokes their live customer sessions', async () => {
  const calls = []
  const executor = {
    query: async (sql, params) => {
      calls.push({ sql, params })
      if (sql.includes('UPDATE albums')) return { rows: [{ share_id: 'share-a' }, { share_id: 'share-b' }] }
      return { rows: [], rowCount: 2 }
    },
  }

  const count = await markExpired(['a', 'b'], executor)

  assert.equal(count, 2)
  const revoke = calls.find(c => c.sql.includes('client_sessions'))
  assert.ok(revoke, 'expected a client_sessions revocation')
  assert.match(revoke.sql, /revoked_at = now\(\)/)
  assert.deepEqual(revoke.params, [['share-a', 'share-b']])
})
