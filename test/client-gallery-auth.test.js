import test from 'node:test'
import assert from 'node:assert/strict'
import jwt from 'jsonwebtoken'
import { createClientGalleryAuthMiddleware } from '../src/middleware/client-gallery-auth.js'

const SECRET = 'client-gallery-auth-test-secret'
const ISSUER = process.env.JWT_ISSUER || 'framedrops'
process.env.JWT_SECRET = SECRET

function token({ sub = 'session-1', shareId = 'folder-1', role = 'client', expiresIn = '1h' } = {}) {
  return jwt.sign({ sub, shareId, role }, SECRET, {
    algorithm: 'HS256',
    issuer: ISSUER,
    audience: 'framedrops-gallery',
    expiresIn,
  })
}

function runMiddleware(middleware, { authToken, shareId }) {
  const res = {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; return this },
  }
  const req = {
    headers: authToken ? { authorization: `Bearer ${authToken}` } : {},
    params: { shareId },
  }
  let nextCalls = 0
  let nextError = null
  return Promise.resolve(middleware(req, res, (err) => {
    nextCalls++
    nextError = err || null
  })).then(() => ({ req, res, nextCalls, nextError }))
}

const LIVE_FOLDERS = { 'folder-1': { id: 'client-1' } }
const LIVE_ALBUMS = { 'album-1': { client_id: 'client-1' }, 'album-2': { client_id: 'another-client' } }

function makeMiddleware(options = {}) {
  return createClientGalleryAuthMiddleware({
    validateSession: async (id) => ({
      data: { id, share_id: 'folder-1' },
    }),
    findClientByShareId: async (shareId) => LIVE_FOLDERS[shareId] || null,
    findAlbumByShareId: async (shareId) => LIVE_ALBUMS[shareId] || null,
    ...options,
  })
}

test('allows an active client session for its exact share', async () => {
  const middleware = makeMiddleware()
  const out = await runMiddleware(middleware, {
    authToken: token(),
    shareId: 'folder-1',
  })

  assert.equal(out.nextCalls, 1)
  assert.equal(out.req.clientSession.shareId, 'folder-1')
  assert.equal(out.res.statusCode, null)
})

test('rejects missing, invalid, and inactive client sessions', async () => {
  const middleware = makeMiddleware({
    validateSession: async () => ({ error: 'Session expired', status: 401 }),
  })

  const missing = await runMiddleware(middleware, { shareId: 'folder-1' })
  const inactive = await runMiddleware(middleware, {
    authToken: token(),
    shareId: 'folder-1',
  })
  const invalid = await runMiddleware(middleware, {
    authToken: 'not-a-token',
    shareId: 'folder-1',
  })

  for (const result of [missing, inactive, invalid]) {
    assert.equal(result.nextCalls, 0)
    assert.equal(result.res.statusCode, 401)
  }
})

test('allows a folder session for an album belonging to the same client only when enabled', async () => {
  const allowed = await runMiddleware(
    makeMiddleware({ allowFolderAlbums: true }),
    { authToken: token(), shareId: 'album-1' },
  )
  const denied = await runMiddleware(
    makeMiddleware({ allowFolderAlbums: true }),
    { authToken: token(), shareId: 'album-2' },
  )
  const exactOnly = await runMiddleware(
    makeMiddleware(),
    { authToken: token(), shareId: 'album-1' },
  )

  assert.equal(allowed.nextCalls, 1)
  assert.equal(denied.nextCalls, 0)
  assert.equal(denied.res.statusCode, 401)
  assert.equal(exactOnly.nextCalls, 0)
  assert.equal(exactOnly.res.statusCode, 401)
})

test('rejects a token whose session row belongs to another share', async () => {
  const middleware = makeMiddleware({
    validateSession: async (id) => ({ data: { id, share_id: 'other-share' } }),
  })
  const out = await runMiddleware(middleware, {
    authToken: token(),
    shareId: 'folder-1',
  })

  assert.equal(out.nextCalls, 0)
  assert.equal(out.res.statusCode, 401)
})

test('rejects a live session once its album is deleted or its folder is unshared', async () => {
  // Share lookups return null for soft-deleted albums and unshared folders.
  const gone = makeMiddleware({
    allowFolderAlbums: true,
    validateSession: async (id) => ({ data: { id, share_id: 'album-1' } }),
    findAlbumByShareId: async () => null,
    findClientByShareId: async () => null,
  })
  const deletedAlbum = await runMiddleware(gone, {
    authToken: token({ shareId: 'album-1' }),
    shareId: 'album-1',
  })

  const unshared = makeMiddleware({
    allowFolderAlbums: true,
    findClientByShareId: async () => null,
  })
  const folderToAlbum = await runMiddleware(unshared, { authToken: token(), shareId: 'album-1' })
  const folderSelf = await runMiddleware(unshared, { authToken: token(), shareId: 'folder-1' })

  for (const result of [deletedAlbum, folderToAlbum, folderSelf]) {
    assert.equal(result.nextCalls, 0)
    assert.equal(result.res.statusCode, 401)
  }
})

test('an album session cannot act as a folder session for sibling albums', async () => {
  const middleware = makeMiddleware({
    allowFolderAlbums: true,
    validateSession: async (id) => ({ data: { id, share_id: 'album-1' } }),
  })
  const out = await runMiddleware(middleware, {
    authToken: token({ shareId: 'album-1' }),
    shareId: 'album-2',
  })

  assert.equal(out.nextCalls, 0)
  assert.equal(out.res.statusCode, 401)
})
