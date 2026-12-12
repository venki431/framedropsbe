# FrameDrops Backend Context

This repository contains the FrameDrops REST API. The Vue SPA is maintained
separately in `../framedrops`. This is a deployed product: preserve existing
API contracts, integrations, and business rules unless the user explicitly
approves a change.

## Stack and Architecture

- Node.js with ES modules, Express, PostgreSQL through `pg`, and parameterized
  SQL. There is no ORM.
- Request handling follows the existing route → controller → service →
  repository structure. Reuse the domain's existing helpers and response
  conventions.
- Razorpay is used in two existing payment flows: photographer-to-platform
  payments and client-to-photographer payments. Webhooks are signature
  verified; never test against live credentials or trigger real payments.
- Swagger/OpenAPI is generated from route documentation and served at
  `/api/docs` and `/api/docs.json` when enabled. Production boot forces Swagger
  off.
- Node's built-in `node:test` is used for backend tests. There is currently no
  npm test script; check `package.json` before choosing a command.

## Authentication and Gallery Access

- Photographer API authentication uses the existing JWT middleware and
  photographer sign-in flows. Do not change auth contracts without tracing
  current callers and compatibility impact.
- Client gallery access uses photographer-issued access codes, not client
  phone OTP. `POST /v1/client-auth/verify-code` validates the code and creates
  a client session/token.
- Gallery, album, photo, and selection routes that serve client data must
  validate the client bearer token with
  `src/middleware/client-gallery-auth.js`. Client-folder sessions may access
  only albums belonging to the same client. Keep OpenAPI security descriptions
  consistent with the route middleware.
- Do not treat opaque share IDs or frontend-only gating as authorization.

## R2 Upload and Image Storage

- Cloudflare R2 is the active object store for new gallery photos. The browser
  obtains a presigned PUT URL, uploads compressed bytes directly to R2, then
  asks the API to finalize the photo record.
- `src/config/r2.js` signs PUT URLs for 1,800 seconds (30 minutes). R2 PUT
  signatures cannot enforce a content-length range; finalize must HEAD the
  stored object and validate its actual size and MIME type before persisting a
  photo row. The default configured maximum is 25 MB.
- Storage keys are album-scoped. Preserve ownership checks, allowed MIME
  validation, reported-size/ETag checks, and orphan cleanup behavior.
- `photos.cloudinary_id` and similarly named fields may remain for legacy
  records or compatibility. Do not use Cloudinary as the assumed active
  storage provider.
- New photo rows store R2 metadata; R2 cleanup/reconciliation and album-expiry
  work is implemented by workers under `src/workers/`.
- The server stores compressed gallery images, not photographer originals.
  The selected-original transfer workflow is browser-side local file copying.

## Database and Configuration

- The current full schema is `src/database/full_schema_v2.sql`. It includes
  destructive `DROP`/`CREATE` statements and is for a fresh, disposable
  database only. Never run it against an existing or production database.
- Incremental SQL migrations live in `src/migrations/`; inspect the current
  schema and migration ordering before applying any. Do not access production
  data or apply migrations without explicit approval.
- Use `.env.example` as the environment-variable reference. Never inspect,
  print, or commit `.env` secrets.
- Current defaults include a 3,000-photo first-client trial for 15 days,
  3,000 photos per client, 500 per album, and default price tiers of
  ₹49/₹99/₹149. Treat these as defaults; environment-backed backend pricing
  is authoritative.
- Preserve the two payment flows, trial accounting, gallery expiry, access
  checks, wallet ledger, and webhook idempotency/retry behavior.

## API and Error Handling

- Route definitions and OpenAPI JSDoc are in `src/routes/` and domain route
  folders. Update API documentation whenever a route's method, inputs, output,
  or security requirements change.
- Keep SQL parameterized. Preserve the existing repository/service/controller
  separation and return/error handling conventions in the touched domain.
- Webhook routes are not authenticated with photographer JWTs; verify the
  provider signature against the raw request body and keep duplicate delivery
  handling safe.
- Do not add a new API contract when an existing endpoint can support the
  approved change compatibly.

## Validation and Safety

- Run focused tests with Node's built-in test runner (for example
  `node --test test/<focused-file>.test.js`), then broaden only as appropriate.
- Review `package.json` scripts before running lint/build commands.
- Never access or modify production data, run destructive schema operations,
  use live payment credentials, or deploy automatically.
- Keep changes surgical; add regression tests for changed behavior and do not
  modify unrelated business logic.
