import test from 'node:test'
import assert from 'node:assert/strict'
import * as photoRepo from '../src/repositories/photo.repository.js'

test('upload capacity locks client before album and counts persisted photos', async () => {
  const statements = []
  const client = {
    async query(sql, params) {
      statements.push({ sql, params })
      if (sql.includes('FROM clients')) return { rows: [{ id: 'client-1' }] }
      if (sql.includes('FROM albums')) return { rows: [{ id: 'album-1', client_id: 'client-1' }] }
      if (sql.includes('FROM photos p')) return { rows: [{ total: 17 }] }
      if (sql.includes('FROM photos WHERE album_id')) return { rows: [{ total: 9 }] }
      throw new Error(`Unexpected query: ${sql}`)
    },
  }

  const capacity = await photoRepo.lockUploadCapacity('album-1', 'client-1', client)

  assert.deepEqual(capacity, { albumCount: 9, clientCount: 17, clientId: 'client-1' })
  assert.match(statements[0].sql, /FROM clients[\s\S]*FOR UPDATE/)
  assert.match(statements[1].sql, /FROM albums[\s\S]*FOR UPDATE/)
  assert.equal(statements[2].params[0], 'album-1')
  assert.equal(statements[3].params[0], 'client-1')
})

test('storage ownership lookup returns only persisted key-to-album references', async () => {
  const keys = ['framedrops/album-1/a.jpg', 'framedrops/album-1/b.jpg']
  const client = {
    async query(sql, params) {
      assert.match(sql, /storage_key = ANY/)
      assert.deepEqual(params, [keys])
      return { rows: [{ storage_key: keys[0], album_id: 'album-1' }] }
    },
  }

  const owners = await photoRepo.findStorageKeyAlbums(keys, client)
  assert.deepEqual(owners, new Map([[keys[0], 'album-1']]))
  assert.deepEqual(await photoRepo.findStorageKeyAlbums([], client), new Map())
})
