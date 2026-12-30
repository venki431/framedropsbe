/**
 * Client Auth Routes — gallery access via photographer-issued code.
 *
 * Failed attempts are rate-limited per (shareId, ip), per shareId across
 * all IPs, and per IP across all shares, so brute force can't be absorbed
 * by rotating IPs and a single IP can't hammer many galleries.
 */

import { Router } from 'express'
import rateLimit, { ipKeyGenerator } from 'express-rate-limit'
import { verifyCode } from '../controllers/client-auth.controller.js'
import { asyncHandler } from '../middleware/errorHandler.js'

const router = Router()

const WINDOW_MS = 15 * 60 * 1000
const tooMany = { success: false, data: null, message: 'Too many verification attempts — try again later' }
const shareKey = (req) => (typeof req.body?.shareId === 'string' && req.body.shareId) || 'none'

// Layered throttling (security plan F-09). Only failed attempts count, so a
// customer who enters the right code is never penalised by other traffic.
const verifyLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req, res) => `${shareKey(req)}:${ipKeyGenerator(req, res)}`,
  message: tooMany,
})

// Per-share across all IPs — caps distributed guessing against one gallery.
const verifyShareLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: 50,
  standardHeaders: false,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `share:${shareKey(req)}`,
  message: tooMany,
})

// Per-IP across all shares — stops one client spraying many galleries.
const verifyIpLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: 30,
  standardHeaders: false,
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  keyGenerator: (req, res) => `ip:${ipKeyGenerator(req, res)}`,
  message: tooMany,
})

/**
 * @openapi
 * /v1/client-auth/verify-code:
 *   post:
 *     tags: [Client Auth]
 *     summary: Verify a client gallery access code (public)
 *     description: Failed attempts are rate-limited per (shareId, IP), per shareId, and per IP. Returns a short-lived gallery token on success.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [shareId, code]
 *             properties:
 *               shareId: { type: string }
 *               code:    { type: string, example: 'A4B9-21CC' }
 *     responses:
 *       200:
 *         description: Code accepted.
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiSuccess'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         token: { type: string, description: 'Short-lived gallery access token.' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       429: { $ref: '#/components/responses/RateLimited' }
 */
router.post('/verify-code', verifyIpLimiter, verifyShareLimiter, verifyLimiter, asyncHandler(verifyCode))

export default router
