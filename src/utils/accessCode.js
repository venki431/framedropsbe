/**
 * Gallery access-code helpers.
 *
 * Codes are stored as an HMAC verifier (`code_hash`, used for lookup) plus
 * an AES-256-GCM ciphertext (`code_enc`) so the photographer can still see
 * and re-send the current code. A database-only disclosure therefore no
 * longer reveals usable codes.
 *
 * Keys come from ACCESS_CODE_SECRET when set, otherwise they are derived
 * from JWT_SECRET with HKDF. Changing the source secret invalidates every
 * stored code (photographers must regenerate them).
 */

import crypto from 'crypto'

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const ACCESS_CODE_LENGTH = 6
export const ACCESS_CODE_REGEX = /^[A-Z0-9]{6}$/

let cachedKeys = null
let cachedSource = null

function keys() {
  const source = process.env.ACCESS_CODE_SECRET || process.env.JWT_SECRET
  if (!source) throw new Error('ACCESS_CODE_SECRET or JWT_SECRET must be set')
  if (cachedKeys && cachedSource === source) return cachedKeys
  const derive = (info) => Buffer.from(
    crypto.hkdfSync('sha256', source, 'framedrops-access-code', info, 32)
  )
  cachedKeys = { mac: derive('hmac-v1'), enc: derive('aes-gcm-v1') }
  cachedSource = source
  return cachedKeys
}

export function generateAccessCode() {
  let code = ''
  for (let i = 0; i < ACCESS_CODE_LENGTH; i++) {
    code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]
  }
  return code
}

export function normalizeAccessCode(code) {
  return typeof code === 'string' ? code.toUpperCase().trim() : ''
}

export function hashAccessCode(shareId, code) {
  return crypto
    .createHmac('sha256', keys().mac)
    .update(`${shareId}\u0000${normalizeAccessCode(code)}`)
    .digest('base64url')
}

export function encryptAccessCode(code) {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', keys().enc, iv)
  const ct = Buffer.concat([cipher.update(normalizeAccessCode(code), 'utf8'), cipher.final()])
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.')
}

export function decryptAccessCode(enc) {
  if (typeof enc !== 'string') return null
  const [version, iv, tag, ct] = enc.split('.')
  if (version !== 'v1' || !iv || !tag || !ct) return null
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keys().enc, Buffer.from(iv, 'base64url'))
    decipher.setAuthTag(Buffer.from(tag, 'base64url'))
    return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

/**
 * Read a stored code value that may be either a legacy plaintext code or a
 * `code_enc` ciphertext (callers that SELECT COALESCE(code_enc, code)).
 */
export function readStoredAccessCode(value) {
  if (typeof value !== 'string' || !value) return null
  return value.startsWith('v1.') ? decryptAccessCode(value) : value
}
