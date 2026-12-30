/**
 * Photo Service — business logic for photo management.
 */

import { v4 as uuid } from 'uuid'
import * as photoRepo from '../repositories/photo.repository.js'
import * as albumRepo from '../repositories/album.repository.js'
import * as userRepo from '../repositories/user.repository.js'
import * as billingService from './billing.service.js'
import * as billingRepo from '../repositories/billing.repository.js'
import * as trialService from './trial.service.js'
import * as clientRepo from '../repositories/client.repository.js'
import * as clientPaymentRepo from '../clientPayments/clientPayment.repository.js'
import { CLIENT_MAX_IMAGES, MAX_PHOTOS_PER_ALBUM } from '../config/pricing.js'
import { query, transaction as dbTransaction } from '../config/db.js'
import { detectImageMime, sanitizeFilename } from '../utils/imageValidation.js'
// Storage backend — Cloudflare R2.
import * as r2Provider from '../config/r2.js'
import { recordR2 } from '../lib/circuitBreaker.js'
import { assertPhotoUploadCapacity } from './photoUploadQuota.js'

function parsePositiveInt(v, fallback) {
  const n = Number.parseInt(v, 10)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

// Matches album.service: soft-deleted or worker-expired albums are closed to
// customer reads and owner uploads alike (security plan F-01/F-04).
function isAlbumExpired(album) {
  if (!album) return false
  if (album.is_deleted || album.is_expired) return true
  if (!album.expires_at) return false
  return new Date(album.expires_at) < new Date()
}

async function cleanupUnreferencedR2Objects(storageKeys, context) {
  const keys = [...new Set(storageKeys.filter(Boolean))]
  if (!keys.length) return

  try {
    const referenced = await photoRepo.findStorageKeyAlbums(keys)
    const unreferenced = keys.filter(key => !referenced.has(key))
    if (unreferenced.length) await r2Provider.deleteObjects(unreferenced)
  } catch (err) {
    console.error(`[Photo] ${context} R2 cleanup failed:`, err)
  }
}
// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatPhoto(row) {
  return {
    id:                 row.id,
    albumId:            row.album_id,
    filename:           row.original_file_name || row.filename,
    originalFileName:   row.original_file_name || row.filename,
    compressedFileName: row.compressed_file_name || row.filename,
    url:                row.storage_url || row.url,
    thumbUrl:           row.thumbnail_url || row.thumb_url,
    storageProvider:    row.storage_provider || 'r2',
    storageKey:         row.storage_key,
    width:              row.width,
    height:             row.height,
    size:               row.file_size_original || row.size,
    sizeOriginal:       row.file_size_original || row.size,
    sizeCompressed:     row.file_size_compressed || row.size,
    mimeType:           row.mime_type,
    uploadStatus:       row.upload_status || 'uploaded',
    takenAt:            row.taken_at,
    createdAt:          row.created_at,
    selectedByClient:   row.selected_by_client
  }
}

// ─── Service methods ─────────────────────────────────────────────────────────

export async function listPhotos(albumId, { page = 1, perPage = 50, userId } = {}) {
  // Ownership enforcement: when a userId is provided (authenticated owner
  // path) the album must belong to them. listPhotosByShareId calls this
  // without userId after its own share-link + payment gate passes.
  if (userId) {
    const album = await albumRepo.findById(albumId, userId)
    if (!album) return { error: 'Album not found', status: 404 }
  }

  const pageNum    = parsePositiveInt(page, 1)
  const perPageNum = Math.min(200, parsePositiveInt(perPage, 10))
  const offset     = (pageNum - 1) * perPageNum

  const [total, rows] = await Promise.all([
    photoRepo.count(albumId),
    photoRepo.findAll(albumId, { limit: perPageNum, offset }),
  ])

  return {
    data: rows.map(formatPhoto),
    meta: {
      total,
      page: pageNum,
      perPage: perPageNum,
      totalPages: Math.ceil(total / perPageNum) || 1,
    },
  }
}

/**
 * Single-photo proxy upload: the BE receives the file bytes and PUTs them
 * to R2 server-side. Used by ad-hoc / legacy callers (the bulk pipeline
 * uses sign + finalize and never streams bytes through the BE).
 */
export async function uploadPhoto(albumId, userId, file, headers) {
  const album = await albumRepo.findById(albumId, userId)
  if (!album) return { error: 'Album not found', status: 404 }
  if (!file) return { error: 'No file uploaded', status: 400 }
  if (album.is_locked) return { error: 'Album is locked and cannot accept new uploads', status: 403 }
  if (isAlbumExpired(album)) return { error: 'Album has expired', status: 410 }

  // SECURITY: trust the file's actual bytes, not the declared MIME header.
  const detectedMime = detectImageMime(file.buffer)
  if (!detectedMime) {
    return { error: 'File is not a supported image (jpeg, png, webp, heic)', status: 400 }
  }

  // SECURITY: size is derived from the buffer we actually received — never
  // from a client-supplied header. Attackers used to over/under-report size
  // via x-original-size to manipulate quota/billing.
  const actualSize = file.buffer?.length ?? file.size

  // Filename hygiene: strip path components, control chars; cap length.
  const originalName =
    sanitizeFilename(headers['x-original-filename']) ||
    sanitizeFilename(file.originalname) ||
    `photo-${Date.now()}`

  // Build the R2 key under the album's prefix BEFORE the transaction so
  // upload happens after the cap check but the key is deterministic.
  const ext = detectedMime.split('/')[1] === 'jpeg' ? 'jpg' : detectedMime.split('/')[1]
  const storageKey = `framedrops/${albumId}/${uuid()}.${ext}`

  let objectUploaded = false
  let result
  try {
    result = await dbTransaction(async (client) => {
      const capacity = await photoRepo.lockUploadCapacity(albumId, album.client_id, client)
      assertPhotoUploadCapacity({ ...capacity, addCount: 1 })
      if (capacity.clientId) {
        await trialService.evaluateUploadGate(
          { userId, clientId: capacity.clientId, addCount: 1 },
          client
        )
      }

      // Upload while the same transaction holds the client and album locks,
      // so concurrent finalizations cannot pass the capacity check together.
      const uploaded = await r2Provider.uploadServerSide({
        body:        file.buffer,
        key:         storageKey,
        contentType: detectedMime,
      })
      objectUploaded = true
      recordR2(true)

      const photoId = uuid()
      const publicUrl = r2Provider.buildPublicUrl(storageKey)
      const thumbUrl  = r2Provider.buildThumbUrl(storageKey)
      const photo = await photoRepo.create({
        id:                   photoId,
        album_id:             albumId,
        filename:             originalName,
        original_file_name:   originalName,
        compressed_file_name: originalName,
        storage_provider:     'r2',
        storage_key:          storageKey,
        storage_etag:         uploaded.etag || null,
        url:                  publicUrl,
        thumb_url:            thumbUrl,
        storage_url:          publicUrl,
        thumbnail_url:        thumbUrl,
        width:                0,
        height:               0,
        size:                 actualSize,
        file_size_original:   actualSize,
        file_size_compressed: actualSize,
        mime_type:            detectedMime,
        upload_status:        'uploaded',
      }, client)

      await albumRepo.incrementImageCount(albumId, client)
      if (capacity.clientId) {
        await trialService.bindTrialIfFirstUpload(
          { userId, clientId: capacity.clientId },
          client
        )
        await trialService.consumeTrialIfLimitReached(
          { userId, clientId: capacity.clientId },
          client
        )
      }

      return { photo }
    })
  } catch (err) {
    if (objectUploaded) await cleanupUnreferencedR2Objects([storageKey], 'legacy upload')
    if (err?.status) {
      return {
        error: err.message,
        status: err.status,
        code: err.code,
        data: err.extra,
      }
    }
    throw err
  }

  try { await billingRepo.incrementLifetimeUploads(userId) }
  catch (err) { console.error('[Photo] billing increment failed:', err) }
  try { await billingService.recalculateAlbumPricing(albumId, userId) }
  catch (err) { console.error('[Photo] pricing recalculation failed:', err) }

  return { data: formatPhoto(result.photo) }
}

/**
 * Issue a signed, short-lived direct-upload payload for an album.
 * The browser PUTs directly to R2; this path never touches the file bytes.
 * Cap + expiry + lock checks happen up-front so we don't hand out
 * signatures for albums that can't accept uploads.
 *
 * R2 PUT presigns pin Bucket+Key+Content-Type, but cannot bind a maximum
 * content length. The actual object size is verified during finalize.
 */
export async function signUpload(albumId, userId, fileMeta = null) {
  const album = await albumRepo.findById(albumId, userId)
  if (!album) return { error: 'Album not found', status: 404 }
  if (album.is_locked) return { error: 'Album is locked and cannot accept new uploads', status: 403 }
  if (isAlbumExpired(album)) return { error: 'Album has expired', status: 410 }
  const albumCount = await photoRepo.count(albumId)
  if (albumCount >= MAX_PHOTOS_PER_ALBUM) {
    return {
      error: `Album limit reached (max ${MAX_PHOTOS_PER_ALBUM} images per album).`,
      status: 400,
      code: 'ALBUM_LIMIT_REACHED',
    }
  }

  if (album.client_id) {
    const clientCount = await photoRepo.countForClient(album.client_id)
    if (clientCount >= CLIENT_MAX_IMAGES) {
      return {
        error: `Client image limit reached (${CLIENT_MAX_IMAGES}). Delete some photos to upload more.`,
        status: 403,
        code: 'CLIENT_LIMIT_REACHED',
      }
    }
  }

  try {
    const signed = await r2Provider.signDirectUpload({
      albumId,
      fileName: fileMeta?.fileName || `photo-${Date.now()}.jpg`,
      fileType: fileMeta?.fileType || 'image/jpeg',
      // fileSize is an early sanity check; actual bytes are verified at
      // finalize because the R2 PUT signature cannot bind content length.
      fileSize: fileMeta?.fileSize || 256,
    })
    return { data: signed }
  } catch (err) {
    recordR2(false)
    return { error: err.message || 'R2 sign failed', status: err.status || 502 }
  }
}

/**
 * Finalize a direct-upload: verify the asset on R2 (can't trust the
 * browser's claim alone), then insert the DB row under a FOR-UPDATE cap
 * check.
 *
 * Body shape: { storageKey, etag?, bytes?, width?, height?, format?,
 *               originalName? }
 *
 * On any failure the R2 object is deleted so we don't leak orphans.
 */
export async function finalizeUpload(albumId, userId, body) {
  const album = await albumRepo.findById(albumId, userId)
  if (!album) return { error: 'Album not found', status: 404 }
  if (album.is_locked) return { error: 'Album is locked and cannot accept new uploads', status: 403 }
  if (isAlbumExpired(album)) return { error: 'Album has expired', status: 410 }

  const expectedPrefix = `framedrops/${albumId}/`
  const storageKey = typeof body?.storageKey === 'string' ? body.storageKey : ''
  if (!storageKey || !storageKey.startsWith(expectedPrefix)) {
    return { error: 'Invalid storageKey', status: 400 }
  }
  let head
  try {
    head = await r2Provider.verifyPhotoUpload(storageKey, {
      reportedBytes: body?.bytes,
      expectedEtag: body?.etag,
    })
    recordR2(true)
  } catch (err) {
    recordR2(false)
    await cleanupUnreferencedR2Objects([storageKey], 'single finalize validation')
    if (err?.status) {
      return { error: err.message, status: err.status }
    }
    return { error: 'Upload not found on R2', status: 400 }
  }

  const mimeType = head.contentType
  const originalName = sanitizeFilename(body?.originalName) || `photo-${Date.now()}`
  const publicUrl = r2Provider.buildPublicUrl(storageKey)
  const thumbUrl = r2Provider.buildThumbUrl(storageKey)

  let result
  try {
    result = await dbTransaction(async (client) => {
      const capacity = await photoRepo.lockUploadCapacity(albumId, album.client_id, client)
      const existingKeys = await photoRepo.findStorageKeyAlbums([storageKey], client)
      const existingAlbumId = existingKeys.get(storageKey)
      if (existingAlbumId && existingAlbumId !== albumId) {
        const err = new Error('Storage key already belongs to another album')
        err.status = 409
        err.code = 'STORAGE_KEY_CONFLICT'
        throw err
      }

      const isNew = !existingAlbumId
      if (isNew) {
        assertPhotoUploadCapacity({ ...capacity, addCount: 1 })
        if (capacity.clientId) {
          await trialService.evaluateUploadGate(
            { userId, clientId: capacity.clientId, addCount: 1 },
            client
          )
        }
      }

      const upserted = await photoRepo.upsertByStorageKey({
        id:                   uuid(),
        album_id:             albumId,
        filename:             originalName,
        original_file_name:   originalName,
        compressed_file_name: originalName,
        storage_key:          storageKey,
        storage_etag:         head.etag,
        url:                  publicUrl,
        thumb_url:            thumbUrl,
        storage_url:          publicUrl,
        thumbnail_url:        thumbUrl,
        width:                Number(body?.width) || 0,
        height:               Number(body?.height) || 0,
        size:                 head.contentLength,
        file_size_original:   head.contentLength,
        file_size_compressed: head.contentLength,
        mime_type:            mimeType,
      }, client)

      if (upserted.inserted) {
        await albumRepo.incrementImageCount(albumId, client)
        if (capacity.clientId) {
          await trialService.bindTrialIfFirstUpload(
            { userId, clientId: capacity.clientId },
            client
          )
          await trialService.consumeTrialIfLimitReached(
            { userId, clientId: capacity.clientId },
            client
          )
        }
      }
      return { photo: upserted, isNew: upserted.inserted }
    })
  } catch (err) {
    await cleanupUnreferencedR2Objects([storageKey], 'single finalize')
    if (err?.status) return { error: err.message, status: err.status, code: err.code }
    throw err
  }

  if (result.isNew) {
    try { await billingRepo.incrementLifetimeUploads(userId) }
    catch (err) { console.error('[Photo] billing increment failed:', err) }
    try { await billingService.recalculateAlbumPricing(albumId, userId) }
    catch (err) { console.error('[Photo] pricing recalculation failed:', err) }
  }
  return { data: formatPhoto(result.photo) }
}

// ─── Bulk upload (high-volume direct-to-R2) ──────────────────────────────────
// Used by the frontend when the user selects > 300 images. Collapses what
// would be ~2N backend round-trips (sign + finalize per file) into ~2N/200
// round-trips by batching signatures up-front and doing a single multi-row
// INSERT at finalize time. All security checks (ownership, lock, expiry,
// client cap) still apply — they just run once per batch instead of per file.

// Batch cap. Bumped 100 → 200 as part of R2 perf tuning: bulk-sign +
// bulk-finalize round-trips have meaningful fixed overhead (auth, tx
// setup, JSON parse, response build), so doubling the batch size halves
// the round-trip count without doubling the per-batch time. Together
// with the bulk upsert + skip-HEAD changes, this dropped 1975-photo
// uploads from 16 min to ~10-12 min.
const BULK_MAX_BATCH = 200
const BULK_ALLOWED_FORMATS = new Set(['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif'])

/**
 * Bulk sign N R2 PUT-presign payloads.
 *
 *   Returns { provider:'r2', uploads:[{ uploadUrl, headers, storageKey, ... }] }
 *
 * The provider field is preserved in the response shape for legacy
 * frontend code paths that still branch on it, but it is always 'r2'.
 *
 * `files` shape: [{ fileName, fileType, fileSize }, ...]. fileSize is an
 * early sanity check; actual bytes are verified at finalize.
 */
export async function bulkSignUpload(albumId, userId, files) {
  const album = await albumRepo.findById(albumId, userId)
  if (!album) return { error: 'Album not found', status: 404 }
  if (album.is_locked) return { error: 'Album is locked and cannot accept new uploads', status: 403 }
  if (isAlbumExpired(album)) return { error: 'Album has expired', status: 410 }

  if (!Array.isArray(files) || files.length === 0) {
    return { error: 'files array is required', status: 400 }
  }
  if (files.length > BULK_MAX_BATCH) {
    return { error: `Batch size exceeds ${BULK_MAX_BATCH}`, status: 400 }
  }

  // Soft early-out only; bulk finalize repeats these checks under row locks.
  const albumCount = await photoRepo.count(albumId)
  if (albumCount + files.length > MAX_PHOTOS_PER_ALBUM) {
    return {
      error: `Album limit reached (max ${MAX_PHOTOS_PER_ALBUM} images per album).`,
      status: 400,
      code: 'ALBUM_LIMIT_REACHED',
    }
  }

  // Client cap — not inside a transaction because the finalize path
  // re-checks under FOR UPDATE. This is a soft early-out so we don't
  // hand out signatures for an album that's already at its cap.
  if (album.client_id) {
    const clientTotal = await photoRepo.countForClient(album.client_id)
    if (clientTotal + files.length > CLIENT_MAX_IMAGES) {
      return {
        error: `Client image limit would be exceeded (${CLIENT_MAX_IMAGES}).`,
        status: 403,
        code: 'CLIENT_LIMIT_REACHED',
      }
    }
  }

  try {
    // PERF: signDirectUpload is CPU-heavy (HMAC-SHA256 + canonical request
    // build per call via AWS SDK's getSignedUrl). Promise.all on 100+
    // files saturates the single Node thread and starves the event loop —
    // measured 4-16s for a 100-file bulk-sign on a quiet server, far
    // worse with concurrent users. Throttle to SIGN_CONCURRENCY in
    // flight at a time. Same total CPU work, but yields between chunks
    // so other requests/timers/finalize work can interleave. Net: still
    // ~3-5s for 100 files, no event-loop stalls.
    const SIGN_CONCURRENCY = 10
    const uploads = new Array(files.length)
    let cursor = 0
    const worker = async () => {
      while (cursor < files.length) {
        const idx = cursor++
        const f = files[idx]
        uploads[idx] = await r2Provider.signDirectUpload({
          albumId,
          fileName: f?.fileName || `photo-${Date.now()}.jpg`,
          fileType: f?.fileType || 'image/jpeg',
          fileSize: Number(f?.fileSize) || 0,
        })
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(SIGN_CONCURRENCY, files.length) }, worker)
    )
    return { data: { provider: 'r2', uploads } }
  } catch (err) {
    // Sign-time failure is almost always config/permissions, not transient.
    // Don't trip the breaker on these — recordR2 is for runtime errors.
    return { error: err.message || 'R2 sign failed', status: err.status || 502 }
  }
}

/**
 * Finalize a bulk upload batch. Each R2 object is checked before the
 * database transaction; persisted size, MIME, and ETag come from R2.
 * Retried finalization remains idempotent through the storage_key index.
 *
 * Body shape per item:
 *   { storageKey, etag?, format, width, height, bytes, originalName? }
 */
export async function bulkFinalizeUpload(albumId, userId, body) {
  const album = await albumRepo.findById(albumId, userId)
  if (!album) return { error: 'Album not found', status: 404 }
  if (album.is_locked) return { error: 'Album is locked and cannot accept new uploads', status: 403 }
  if (isAlbumExpired(album)) return { error: 'Album has expired', status: 410 }

  const uploads = Array.isArray(body?.uploads) ? body.uploads : null
  if (!uploads || uploads.length === 0) {
    return { error: 'uploads array is required', status: 400 }
  }
  if (uploads.length > BULK_MAX_BATCH) {
    return { error: `Batch size exceeds ${BULK_MAX_BATCH}`, status: 400 }
  }

  const expectedPrefix = `framedrops/${albumId}/`

  // ── 1. VALIDATE ─────────────────────────────────────────────────────────
  const r2Items = []
  const submittedKeys = new Set()
  for (const u of uploads) {
    const format = String(u?.format || '').toLowerCase()
    if (!BULK_ALLOWED_FORMATS.has(format)) {
      return { error: `Unsupported format: ${format}`, status: 400 }
    }
    const width        = Number.parseInt(u?.width, 10)  || 0
    const height       = Number.parseInt(u?.height, 10) || 0
    const bytes        = Number(u?.bytes)
    const originalName = sanitizeFilename(u?.originalName) || `photo-${Date.now()}`
    const mimeType     = `image/${format === 'jpg' ? 'jpeg' : format}`

    const storageKey = typeof u?.storageKey === 'string' ? u.storageKey : ''
    if (!storageKey.startsWith(expectedPrefix)) {
      return { error: `Invalid storageKey: ${storageKey}`, status: 400 }
    }
    if (submittedKeys.has(storageKey)) {
      return { error: 'Duplicate storageKey in uploads', status: 400 }
    }
    submittedKeys.add(storageKey)
    if (!Number.isSafeInteger(bytes) || bytes < 1) {
      return { error: 'Invalid upload size', status: 400 }
    }
    r2Items.push({
      storageKey,
      clientEtag: u?.etag || null,
      clientBytes: bytes,
      width, height, originalName, mimeType,
    })
  }

  // Verify object metadata concurrently without serializing R2 HEAD latency.
  const verifiedHeads = new Array(r2Items.length)
  let verifyCursor = 0
  const verifyWorker = async () => {
    while (verifyCursor < r2Items.length) {
      const index = verifyCursor++
      const item = r2Items[index]
      verifiedHeads[index] = await r2Provider.verifyPhotoUpload(item.storageKey, {
        reportedBytes: item.clientBytes,
        expectedEtag: item.clientEtag,
        expectedContentType: item.mimeType,
      })
    }
  }
  try {
    const VERIFY_CONCURRENCY = 10
    await Promise.all(
      Array.from({ length: Math.min(VERIFY_CONCURRENCY, r2Items.length) }, verifyWorker)
    )
    recordR2(true)
  } catch (err) {
    recordR2(false)
    await cleanupUnreferencedR2Objects(
      r2Items.map(item => item.storageKey),
      'bulk finalize validation'
    )
    if (err?.status) return { error: err.message, status: err.status }
    if (err?.$metadata?.httpStatusCode === 404) {
      return { error: 'Upload not found on R2', status: 400 }
    }
    return { error: 'Could not verify uploaded objects on R2', status: 502 }
  }

  const verifiedR2 = r2Items.map((it, index) => {
    const head = verifiedHeads[index]
    return {
      id: uuid(),
      album_id: albumId,
      filename: it.originalName,
      original_file_name: it.originalName,
      compressed_file_name: it.originalName,
      storage_key: it.storageKey,
      storage_etag: head.etag || null,
      url: r2Provider.buildPublicUrl(it.storageKey),
      thumb_url: r2Provider.buildThumbUrl(it.storageKey),
      storage_url: r2Provider.buildPublicUrl(it.storageKey),
      thumbnail_url: r2Provider.buildThumbUrl(it.storageKey),
      width: it.width,
      height: it.height,
      size: head.contentLength,
      file_size_original: head.contentLength,
      file_size_compressed: head.contentLength,
      mime_type: head.contentType,
    }
  })

  const totalInserts = verifiedR2.length
  if (totalInserts === 0) return { error: 'No valid uploads to finalize', status: 400 }

  // ── 3. SHORT TRANSACTION: cap-check, insert, count bump ────────────────
  let dbCommitted = false
  let result
  try {
    result = await dbTransaction(async (client) => {
      const capacity = await photoRepo.lockUploadCapacity(albumId, album.client_id, client)
      const existingKeys = await photoRepo.findStorageKeyAlbums(
        verifiedR2.map(row => row.storage_key),
        client
      )
      for (const [key, existingAlbumId] of existingKeys) {
        if (existingAlbumId !== albumId) {
          const err = new Error('Storage key already belongs to another album')
          err.status = 409
          err.code = 'STORAGE_KEY_CONFLICT'
          throw err
        }
      }

      const newCount = verifiedR2.reduce(
        (count, row) => count + (existingKeys.has(row.storage_key) ? 0 : 1),
        0
      )
      if (newCount > 0) {
        assertPhotoUploadCapacity({ ...capacity, addCount: newCount })
        if (capacity.clientId) {
          await trialService.evaluateUploadGate(
            { userId, clientId: capacity.clientId, addCount: newCount },
            client
          )
        }
      }

      const r2Inserted = await photoRepo.upsertManyByStorageKey(verifiedR2, client)
      const insertedCount = r2Inserted.reduce((n, row) => n + (row.inserted ? 1 : 0), 0)
      if (insertedCount !== newCount) {
        const err = new Error('Upload set changed during finalization; retry the request')
        err.status = 409
        err.code = 'UPLOAD_SET_CHANGED'
        throw err
      }

      if (insertedCount > 0) {
        await albumRepo.incrementImageCountBy(albumId, insertedCount, client)
        if (capacity.clientId) {
          await trialService.bindTrialIfFirstUpload(
            { userId, clientId: capacity.clientId },
            client
          )
          await trialService.consumeTrialIfLimitReached(
            { userId, clientId: capacity.clientId },
            client
          )
        }
      }
      return { rows: r2Inserted, newCount: insertedCount }
    })
    dbCommitted = true

    // Outside the tx — not security-critical, isolating keeps the tx short.
    //
    // PERF: previously incrementLifetimeUploads ran in a `for` loop, one
    // round-trip per row. Replaced with a single UPDATE that adds the
    // batch count atomically — same outcome, one round-trip instead of N.
    //
    // recalculateAlbumPricing was previously called on every batch even
    // mid-upload. The pricing it computes is a function of the album's
    // total image_count vs the user's free quota; calling it 30× during
    // a 3000-photo job recomputes the same numbers 30× with the only
    // change being a slightly higher count each time. The frontend's
    // pricing display is refreshed via /billing/locked-albums when the
    // payment modal opens, so intra-job pricing accuracy isn't user-
    // visible. Skipping it here is safe; the FINAL value lands when the
    // upload job completes (FE can call recalc explicitly via a future
    // /albums/:id/recalc endpoint, or the next upload/delete triggers it).
    // Net: ~30× fewer FOR-UPDATE locks on the album row during a bulk job.
    if (result.newCount > 0) {
      try { await billingRepo.incrementLifetimeUploads(userId, result.newCount) }
      catch (err) { console.error('[Photo] billing bulk increment failed:', err) }
      // Single recalc per batch is still cheap-ish (~50-200ms) and keeps
      // the UI's free-quota display roughly current. Skip mid-batch only.
      // For a multi-batch job this still runs once per batch, which is
      // tolerable and gives correct final pricing without a trailing call.
      try { await billingService.recalculateAlbumPricing(albumId, userId) }
      catch (err) { console.error('[Photo] recalc failed:', err) }
    }

    return { data: { photos: result.rows.map(formatPhoto), count: result.rows.length } }
  } catch (err) {
    if (!dbCommitted) {
      await cleanupUnreferencedR2Objects(
        verifiedR2.map(row => row.storage_key),
        'bulk finalize'
      )
    }
    if (err?.status) return { error: err.message, status: err.status, code: err.code }
    throw err
  }
}

export async function deletePhoto(photoId, userId) {
  const photo = await photoRepo.findByIdWithOwner(photoId)
  if (!photo) return { error: 'Photo not found', status: 404 }
  if (photo.album_user_id !== userId) return { error: 'Access denied', status: 403 }

  // DB state is authoritative. Delete the row (and decrement the counter)
  // atomically FIRST, then do storage cleanup best-effort. The reverse
  // order leaves orphaned rows pointing at dead assets if the DB fails.
  // Also decrement selected_count when the photo was part of the customer
  // selection, so the counter doesn't drift from the flag truth.
  await dbTransaction(async (client) => {
    await photoRepo.deleteById(photo.id, client)
    await albumRepo.decrementImageCount(photo.album_id, client)
    if (photo.selected_by_client) {
      await albumRepo.decrementSelectedCount(photo.album_id, client)
    }
  })

  // R2 cleanup. Some legacy rows have storage_provider=NULL but a
  // storage_key set — that's fine, we still call delete. Rows without a
  // storage_key (very old archives) skip cleanup; the DB row delete above
  // is enough.
  if (photo.storage_key) {
    try { await r2Provider.deleteObjects([photo.storage_key]) }
    catch (err) { console.error('[Photo] R2 cleanup failed:', err) }
  }

  await billingService.recalculateAlbumPricing(photo.album_id, userId)
  return { data: null }
}

export async function bulkDeletePhotos(ids, userId) {
  if (!Array.isArray(ids) || ids.length === 0) {
    return { error: 'Photo IDs array is required', status: 400 }
  }
  // Cap the batch — prevents gigantic requests from locking many rows
  // and slamming the storage backend in one shot.
  const MAX_BULK = 500
  if (ids.length > MAX_BULK) {
    return { error: `Cannot delete more than ${MAX_BULK} photos at once`, status: 400 }
  }

  // Ownership filter is enforced by the JOIN; any ids not owned by the
  // caller are silently excluded rather than leaking existence.
  const photos = await photoRepo.findByIdsWithOwner(ids, userId)
  if (!photos || photos.length === 0) return { error: 'No matching photos found', status: 404 }

  const r2Keys = []
  const photoIds = []
  const albumCounts = {}
  const albumSelectedCounts = {}
  for (const photo of photos) {
    photoIds.push(photo.id)
    if (photo.storage_key) r2Keys.push(photo.storage_key)
    albumCounts[photo.album_id] = (albumCounts[photo.album_id] || 0) + 1
    if (photo.selected_by_client) {
      albumSelectedCounts[photo.album_id] = (albumSelectedCounts[photo.album_id] || 0) + 1
    }
  }

  // All DB deletes + counter decrements in one transaction. Failure of
  // any single step rolls back the whole batch — no split state where
  // some rows are gone and others aren't.
  await dbTransaction(async (client) => {
    await photoRepo.deleteByIds(photoIds, client)
    for (const [albumId, count] of Object.entries(albumCounts)) {
      await albumRepo.decrementImageCountBy(albumId, count, client)
    }
    for (const [albumId, count] of Object.entries(albumSelectedCounts)) {
      await albumRepo.decrementSelectedCountBy(albumId, count, client)
    }
  })

  // Storage cleanup runs after the DB commit so a backend hiccup doesn't
  // strand the user with an undeletable photo. Best-effort — orphaned
  // bytes get swept by the album-expiry + orphan-reaper crons.
  if (r2Keys.length) {
    try { await r2Provider.deleteObjects(r2Keys) }
    catch (err) { console.error('[Photo] R2 bulk cleanup failed:', err) }
  }

  // Recalculate pricing for each affected album after image removal
  for (const albumId of Object.keys(albumCounts)) {
    await billingService.recalculateAlbumPricing(albumId, userId)
  }

  return { data: { deletedCount: photos.length } }
}

export async function listPhotosByShareId(shareId, { page = 1, perPage = 50 }) {
  const album = await albumRepo.findByShareId(shareId)
  if (!album) return { error: 'Gallery not found', status: 404 }
  if (isAlbumExpired(album)) return { error: 'This gallery link has expired', status: 410 }

  const parentClient = await clientRepo.findByIdPublic(album.client_id)
  if (parentClient?.is_payment_required) {
    // SECURITY: if the client requires payment but this album has no
    // delivery_id, we MUST NOT serve photos. Previously the gate was
    // skipped entirely when delivery_id was null, leaking the gallery.
    if (!album.delivery_id) {
      return { error: 'Payment required to access these photos', status: 402 }
    }
    const paid = await clientPaymentRepo.findSuccessfulByDeliveryId(album.delivery_id)
    if (!paid) {
      return { error: 'Payment required to access these photos', status: 402 }
    }
  }

  return listPhotos(album.id, { page, perPage })
}

/**
 * All photos the client favourited in a shared gallery, full objects (not just
 * IDs), independent of pagination.
 *
 * The client gallery loads photos 50-at-a-time via infinite scroll, but the
 * Favorites tab must show EVERY selected photo regardless of which batches have
 * scrolled into view. The selection endpoint returns only IDs (no thumb URLs),
 * so the FE can't render un-loaded favourites — hence this endpoint.
 *
 * Access model mirrors listPhotosByShareId (gallery-not-found / expired / Flow-2
 * payment gate). It is NOT billing-gated like the photographer-side
 * getSelectedPhotos: the client is viewing their own selections inside a gallery
 * they already have access to, not downloading originals.
 */
export async function listSelectedPhotosByShareId(shareId) {
  const album = await albumRepo.findByShareId(shareId)
  if (!album) return { error: 'Gallery not found', status: 404 }
  if (isAlbumExpired(album)) return { error: 'This gallery link has expired', status: 410 }

  const parentClient = await clientRepo.findByIdPublic(album.client_id)
  if (parentClient?.is_payment_required) {
    if (!album.delivery_id) {
      return { error: 'Payment required to access these photos', status: 402 }
    }
    const paid = await clientPaymentRepo.findSuccessfulByDeliveryId(album.delivery_id)
    if (!paid) {
      return { error: 'Payment required to access these photos', status: 402 }
    }
  }

  const rows = await photoRepo.findSelectedByAlbumId(album.id)
  return { data: rows.map(formatPhoto) }
}

export async function getSelectedPhotoNames(albumId, userId) {
  const album = await albumRepo.findById(albumId, userId)
  if (!album) return { error: 'Album not found', status: 404 }

  // Enforce download billing: check free tier + client/album payment
  const access = await billingService.checkDownloadAccess(userId, albumId)
  if (!access.allowed) {
    return { error: access.reason, status: 402, code: 'PAYMENT_REQUIRED' }
  }

  const rows = await photoRepo.findSelectedByAlbumId(albumId)
  const names = rows.map(r => r.original_file_name).filter(Boolean)

  return { data: names }
}

export async function getSelectedPhotos(albumId, userId) {
  const album = await albumRepo.findById(albumId, userId)
  if (!album) return { error: 'Album not found', status: 404 }

  // Enforce download billing: check free tier + client/album payment
  const access = await billingService.checkDownloadAccess(userId, albumId)
  if (!access.allowed) {
    return { error: access.reason, status: 402, code: 'PAYMENT_REQUIRED' }
  }

  const rows = await photoRepo.findSelectedByAlbumId(albumId)

  // Transfer Selected is a local folder copy via the File System Access API —
  // it only needs the original filenames to match against the photographer's
  // source folder. Everything else was dead weight on the wire (~90% of payload).
  const photos = rows
    .map(r => ({ originalFileName: r.original_file_name }))
    .filter(p => p.originalFileName)

  return {
    data: {
      photos,
      totalSelected: photos.length,
    },
  }
}
