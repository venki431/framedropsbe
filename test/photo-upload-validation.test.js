import test from 'node:test'
import assert from 'node:assert/strict'
import { validatePhotoHead, validatePhotoSignature, signDirectUpload } from '../src/config/r2.js'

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

const JPEG_PREFIX = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1])
const PNG_PREFIX = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

test('finalize rejects objects whose bytes are not an image of the declared type', () => {
  assert.doesNotThrow(() => validatePhotoSignature(JPEG_PREFIX, 'image/jpeg'))
  for (const [prefix, type] of [
    [PNG_PREFIX, 'image/jpeg'],
    [Buffer.from('<html><script>'), 'image/jpeg'],
    [Buffer.alloc(0), 'image/png'],
  ]) {
    assert.throws(() => validatePhotoSignature(prefix, type), (err) => err.status === 400)
  }
})

test('direct-upload signing binds type, cache policy, and exact size, and refuses non-photo types', async () => {
  Object.assign(process.env, {
    R2_ACCOUNT_ID: 'test-account',
    R2_ACCESS_KEY_ID: 'test-key',
    R2_SECRET_ACCESS_KEY: 'test-secret',
    R2_BUCKET: 'test-bucket',
    R2_PUBLIC_HOST: 'cdn.example.test',
  })
  delete process.env.R2_UPLOAD_IF_NONE_MATCH

  const signed = await signDirectUpload({
    albumId: 'album-1', fileName: 'a.jpg', fileType: 'image/jpeg', fileSize: 4096,
  })
  const signedHeaders = new URL(signed.uploadUrl).searchParams.get('X-Amz-SignedHeaders').split(';')
  for (const header of ['content-type', 'cache-control', 'content-length']) {
    assert.ok(signedHeaders.includes(header), `${header} must be signed`)
  }
  assert.equal(signed.headers['Content-Length'], undefined)

  await assert.rejects(
    signDirectUpload({ albumId: 'album-1', fileName: 'a.pdf', fileType: 'application/pdf', fileSize: 4096 }),
    (err) => err.status === 400,
  )
})
