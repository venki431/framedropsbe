import assert from 'node:assert/strict'
import test from 'node:test'
import express from 'express'
import { formatAlbumFollowupDetails, isValidAlbumId } from '../src/admin/services/albumDetails.js'
import { getAlbumFollowupDetails } from '../src/admin/services/admin.service.js'
import albumsRoutes from '../src/admin/routes/albums.routes.js'
import { requireAdmin } from '../src/admin/middleware/adminAuth.js'

const ALBUM_ID = '123e4567-e89b-12d3-a456-426614174000'

test('validates UUID album IDs before querying the repository', async () => {
  assert.equal(isValidAlbumId(ALBUM_ID), true)
  assert.equal(isValidAlbumId('not-an-id'), false)
  assert.deepEqual(await getAlbumFollowupDetails('not-an-id'), {
    error: 'Invalid album ID',
    status: 400,
  })
})

test('formats contacts, counts and gallery access without returning internal secrets', () => {
  const formatted = formatAlbumFollowupDetails({
    id: ALBUM_ID,
    name: 'Wedding',
    status: 'pending',
    image_count: '12',
    selected_count: '3',
    created_at: '2026-02-01T10:00:00.000Z',
    expires_at: null,
    is_expired: false,
    is_deleted: false,
    selection_status: 'draft',
    selection_submitted_at: null,
    customer_name: 'Customer',
    customer_phone: '+911234567890',
    customer_email: 'customer@example.com',
    photographer_business_name: 'Studio',
    photographer_registered_name: 'Photographer',
    photographer_phone: '+919876543210',
    photographer_email: 'photographer@example.com',
    share_id: 'share-id',
    access_code: 'AB12CD',
    has_password: true,
    password: '$2b$12$must-not-be-returned',
    reset_token: 'must-not-be-returned',
  })

  assert.equal(formatted.totalPhotos, 12)
  assert.equal(formatted.selectedPhotos, 3)
  assert.deepEqual(formatted.customer, {
    name: 'Customer',
    phone: '+911234567890',
    email: 'customer@example.com',
  })
  assert.deepEqual(formatted.photographer, {
    businessName: 'Studio',
    registeredName: 'Photographer',
    phone: '+919876543210',
    email: 'photographer@example.com',
  })
  assert.equal(formatted.gallery.accessCode, 'AB12CD')
  assert.equal(formatted.gallery.passwordSet, true)
  assert.match(formatted.gallery.url, /\/gallery\/share-id$/)
  assert.equal('password' in formatted, false)
  assert.equal('reset_token' in formatted, false)
})

test('uses the client-folder URL and shared gallery code when the client is shared', () => {
  const formatted = formatAlbumFollowupDetails({
    id: ALBUM_ID,
    name: 'Wedding',
    status: 'pending',
    image_count: 1,
    selected_count: 0,
    share_id: 'album-share',
    client_share_id: 'client-share',
    access_code: 'XY23AB',
  })

  assert.match(formatted.gallery.url, /\/gallery\/client\/client-share$/)
  assert.equal(formatted.gallery.accessCode, 'XY23AB')
})

test('protects the album follow-up route with the existing Admin authentication guard', async (t) => {
  const app = express()
  app.use('/v1/admin/albums', requireAdmin, albumsRoutes)
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  }))

  const address = server.address()
  const response = await fetch(`http://127.0.0.1:${address.port}/v1/admin/albums/${ALBUM_ID}/details`)
  assert.equal(response.status, 401)
})
