-- ════════════════════════════════════════════════════════════════════════════
-- Migration 17 — GALLERY ACCESS HARDENING (security plan F-01 / F-09)
--
-- 1. album_access_codes.code_hash / code_enc
--    Access codes are no longer stored in plaintext. `code_hash` is an
--    HMAC-SHA256 verifier used for lookup; `code_enc` is an AES-256-GCM
--    ciphertext so the photographer UI / share email can still re-display
--    the current code. Legacy rows keep their plaintext `code` until they
--    are verified or rotated, at which point the application backfills
--    code_hash / code_enc and clears `code`.
--
-- 2. client_sessions.access_code_id
--    Binds a customer session to the access-code row that minted it so
--    rotating a code revokes exactly the sessions created with the old
--    code (other customers' codes on the same share are untouched).
--
-- APPLY ORDER: after 16_platform_dues.sql, and BEFORE deploying the backend
-- build that ships this file — the new code reads and writes these columns.
-- Idempotent (IF NOT EXISTS guards).
-- ════════════════════════════════════════════════════════════════════════════

BEGIN;

ALTER TABLE album_access_codes
  ADD COLUMN IF NOT EXISTS code_hash TEXT,
  ADD COLUMN IF NOT EXISTS code_enc  TEXT;

ALTER TABLE album_access_codes
  ALTER COLUMN code DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_access_codes_share_code_hash
  ON album_access_codes(share_id, code_hash);

ALTER TABLE client_sessions
  ADD COLUMN IF NOT EXISTS access_code_id UUID
    REFERENCES album_access_codes(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_client_sessions_access_code
  ON client_sessions(access_code_id) WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_client_sessions_share_active
  ON client_sessions(share_id) WHERE revoked_at IS NULL;

COMMIT;
