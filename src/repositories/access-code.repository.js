/**
 * Access Code Repository — customer-specific codes for paid album access.
 *
 * Codes are persisted as an HMAC verifier (`code_hash`) plus an encrypted
 * copy (`code_enc`); see utils/accessCode.js. Rows written before
 * migration 17 still carry a plaintext `code` and are upgraded the first
 * time they are verified or rotated. Returned rows expose the decrypted
 * value as `code` so callers keep the historical shape.
 */

import { query } from '../config/db.js'
import {
  hashAccessCode,
  encryptAccessCode,
  decryptAccessCode,
  normalizeAccessCode,
} from '../utils/accessCode.js'
import * as clientAuthRepo from './client-auth.repository.js'

function present(row) {
  if (!row) return null
  const { code_hash: _hash, code_enc: enc, ...rest } = row
  return { ...rest, code: enc ? decryptAccessCode(enc) : row.code }
}

export async function findByShareAndPhone(shareId, phone) {
  const { rows } = await query(
    'SELECT * FROM album_access_codes WHERE share_id = $1 AND phone = $2',
    [shareId, phone]
  )
  return present(rows[0])
}

export async function findByShareAndCode(shareId, code) {
  const normalized = normalizeAccessCode(code)
  const { rows } = await query(
    `SELECT * FROM album_access_codes
      WHERE share_id = $1
        AND (code_hash = $2 OR (code_hash IS NULL AND code = $3))
      LIMIT 1`,
    [shareId, hashAccessCode(shareId, normalized), normalized]
  )
  const row = rows[0]
  if (!row) return null

  if (!row.code_hash) {
    await query(
      `UPDATE album_access_codes
          SET code_hash = $2, code_enc = $3, code = NULL
        WHERE id = $1 AND code_hash IS NULL`,
      [row.id, hashAccessCode(shareId, normalized), encryptAccessCode(normalized)]
    )
  }
  return present(row)
}

/**
 * Create or rotate the code for (share, phone). Rotating revokes every
 * customer session that was minted with the previous code.
 */
export async function upsert({ albumId, shareId, phone, code, createdBy }) {
  const normalized = normalizeAccessCode(code)
  const { rows } = await query(
    `INSERT INTO album_access_codes (album_id, share_id, phone, code, code_hash, code_enc, created_by)
     VALUES ($1, $2, $3, NULL, $4, $5, $6)
     ON CONFLICT (share_id, phone) DO UPDATE
        SET code = NULL, code_hash = $4, code_enc = $5, created_at = NOW()
     RETURNING *`,
    [albumId, shareId, phone, hashAccessCode(shareId, normalized), encryptAccessCode(normalized), createdBy]
  )
  await clientAuthRepo.revokeSessionsByAccessCodeId(rows[0].id)
  return { ...present(rows[0]), code: normalized }
}

export async function deleteByShareId(shareId) {
  if (!shareId) return 0
  const { rowCount } = await query('DELETE FROM album_access_codes WHERE share_id = $1', [shareId])
  return rowCount
}

export async function listByAlbum(albumId) {
  const { rows } = await query(
    'SELECT * FROM album_access_codes WHERE album_id = $1 ORDER BY created_at DESC',
    [albumId]
  )
  return rows.map(present)
}
