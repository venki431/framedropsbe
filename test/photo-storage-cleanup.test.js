import test from 'node:test'
import assert from 'node:assert/strict'
import { clearStorageRefsForAlbum } from '../src/repositories/photo.repository.js'

test('storage cleanup clears removed R2 URLs and matching album covers while preserving legacy URLs', async () => {
  const calls = []
  await clearStorageRefsForAlbum('album-1', {
    query: async (sql, params) => {
      calls.push({ sql, params })
      return { rows: [] }
    },
  })

  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].params, ['album-1'])
  assert.match(calls[0].sql, /storage_provider = 'r2'/)
  assert.match(calls[0].sql, /cover_image = CASE WHEN EXISTS/)
  assert.match(calls[0].sql, /cover_url = CASE WHEN EXISTS/)
  assert.match(calls[0].sql, /url\s*=\s*CASE WHEN storage_provider = 'r2' THEN NULL ELSE url END/)
  assert.match(calls[0].sql, /thumb_url\s*=\s*CASE WHEN storage_provider = 'r2' THEN NULL ELSE thumb_url END/)
})
