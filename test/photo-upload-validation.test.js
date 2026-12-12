import test from 'node:test'
import assert from 'node:assert/strict'
import { validatePhotoHead } from '../src/config/r2.js'

const limits = { minBytes: 256, maxBytes: 1000 }

function photoHead(overrides = {}) {
  return {
    contentType: 'image/jpeg',
    contentLength: 500,
    etag: 'r2-etag',
    ...overrides,
  }
}

test('accepts actual object sizes at both configured boundaries', () => {
  assert.equal(
    validatePhotoHead(photoHead({ contentLength: 256 }), { reportedBytes: 256 }, limits).contentLength,
    256,
  )
  assert.equal(
    validatePhotoHead(photoHead({ contentLength: 1000 }), { reportedBytes: 1000 }, limits).contentLength,
    1000,
  )
})

test('rejects actual object sizes below minimum or above maximum', () => {
  for (const contentLength of [255, 1001]) {
    assert.throws(
      () => validatePhotoHead(photoHead({ contentLength }), {}, limits),
      (err) => err.status === 400,
    )
  }
})

test('rejects missing sizes and mismatches with the client-reported byte count', () => {
  assert.throws(
    () => validatePhotoHead(photoHead({ contentLength: undefined }), {}, limits),
    (err) => err.status === 400,
  )
  assert.throws(
    () => validatePhotoHead(photoHead(), { reportedBytes: 499 }, limits),
    (err) => err.status === 400,
  )
})

test('rejects unsupported or unexpected MIME types and mismatched ETags', () => {
  assert.throws(
    () => validatePhotoHead(undefined, {}, limits),
    (err) => err.status === 400,
  )
  assert.throws(
    () => validatePhotoHead(photoHead({ contentType: 'application/pdf' }), {}, limits),
    (err) => err.status === 400,
  )
  assert.throws(
    () => validatePhotoHead(photoHead(), { expectedContentType: 'image/png' }, limits),
    (err) => err.status === 400,
  )
  assert.throws(
    () => validatePhotoHead(photoHead(), { expectedEtag: 'different' }, limits),
    (err) => err.status === 400,
  )
})
