import test from 'node:test'
import assert from 'node:assert/strict'
import { CLIENT_MAX_IMAGES, MAX_PHOTOS_PER_ALBUM } from '../src/config/pricing.js'
import { assertPhotoUploadCapacity } from '../src/services/photoUploadQuota.js'

test('upload capacity allows uploads up to both configured limits', () => {
  assert.doesNotThrow(() => assertPhotoUploadCapacity({
    albumCount: MAX_PHOTOS_PER_ALBUM - 1,
    clientCount: CLIENT_MAX_IMAGES - 1,
    clientId: 'client-1',
    addCount: 1,
  }))
})

test('upload capacity rejects album and client overages with stable status codes', () => {
  assert.throws(
    () => assertPhotoUploadCapacity({
      albumCount: MAX_PHOTOS_PER_ALBUM,
      clientCount: 0,
      clientId: null,
      addCount: 1,
    }),
    error => error.status === 400 && error.code === 'ALBUM_LIMIT_REACHED'
  )

  assert.throws(
    () => assertPhotoUploadCapacity({
      albumCount: 0,
      clientCount: CLIENT_MAX_IMAGES,
      clientId: 'client-1',
      addCount: 1,
    }),
    error => error.status === 403 && error.code === 'CLIENT_LIMIT_REACHED'
  )
})

test('upload capacity rejects invalid batch sizes', () => {
  assert.throws(
    () => assertPhotoUploadCapacity({
      albumCount: 0,
      clientCount: 0,
      clientId: null,
      addCount: 0,
    }),
    error => error.status === 400
  )
})
