/**
 * Admin Platform Dues routes — `/v1/admin/platform-dues/*`.
 * Mounted behind requireAdmin (applied once in server.js).
 */

import { Router } from 'express'
import rateLimit, { ipKeyGenerator } from 'express-rate-limit'
import { asyncHandler } from '../../middleware/errorHandler.js'
import { requireSuperAdmin } from '../middleware/adminAuth.js'
import * as ctrl from '../controllers/platformDues.controller.js'

const router = Router()

const adminWriteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req, res) => req.adminUser?.id || ipKeyGenerator(req, res),
  message: { success: false, data: null, message: 'Admin write rate limit exceeded' },
})

/**
 * @openapi
 * /v1/admin/platform-dues:
 *   get:
 *     tags: [Admin]
 *     summary: List platform dues (Flow-1 unlock fees owed to the platform)
 *     description: >
 *       One row per album due. `amount` is the frozen per-album fee; outstanding
 *       totals (summary / user detail / wallets) are priced per client bracket.
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: search, schema: { type: string }, description: 'Photographer name/email/phone/ID, album, client, due ID, clearing transaction ID, or Razorpay order/payment ID.' }
 *       - { in: query, name: status, schema: { type: string, enum: [unpaid, paid, waived] }, description: Payment status. }
 *       - { in: query, name: dueStatus, schema: { type: string, enum: [overdue, current, partial] }, description: 'overdue = unpaid past PLATFORM_DUE_OVERDUE_DAYS; current = unpaid, not overdue; partial = client has both paid and unpaid dues.' }
 *       - { in: query, name: userId, schema: { type: string, format: uuid } }
 *       - { in: query, name: dateField, schema: { type: string, enum: [created, resolved] }, description: 'Apply from/to to the due creation date or the paid/waived date. Omit for all dates.' }
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to, schema: { type: string, format: date } }
 *       - { in: query, name: sortBy, schema: { type: string, enum: [createdAt, amount, status, photographer, album, client, ageDays, resolvedAt], default: createdAt } }
 *       - { in: query, name: sortDir, schema: { type: string, enum: [asc, desc], default: desc } }
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/PerPage'
 *     responses:
 *       200: { description: Dues list with pagination meta. }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 */
router.get('/', asyncHandler(ctrl.listDues))

/**
 * @openapi
 * /v1/admin/platform-dues/summary:
 *   get:
 *     tags: [Admin]
 *     summary: Platform dues KPIs
 *     description: Snapshot figures are as of now; period figures use from/to and the equal-length previous window.
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to, schema: { type: string, format: date } }
 *     responses:
 *       200: { description: Dues KPIs. }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /v1/admin/platform-dues/users/{userId}:
 *   get:
 *     tags: [Admin]
 *     summary: One photographer's outstanding dues, due history, and platform payment history
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: userId, required: true, schema: { type: string, format: uuid } }
 *     responses:
 *       200: { description: User dues detail. }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 */
/**
 * @openapi
 * /v1/admin/platform-dues/photographers:
 *   get:
 *     tags: [Admin]
 *     summary: Platform dues grouped by photographer
 *     description: >
 *       One row per photographer with any platform due. `outstandingPaise` is what they owe now
 *       (per-client bracket pricing, identical to the Wallets `outstandingDues` column).
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: search, schema: { type: string }, description: 'Photographer name/email/phone/ID, clearing transaction ID, or Razorpay order/payment ID.' }
 *       - { in: query, name: status, schema: { type: string, enum: [outstanding, settled] } }
 *       - { in: query, name: dueStatus, schema: { type: string, enum: [overdue, current, partial] } }
 *       - { in: query, name: dateField, schema: { type: string, enum: [created, resolved] }, description: 'Photographers with a due raised / paid-or-waived within from–to.' }
 *       - { in: query, name: from, schema: { type: string, format: date } }
 *       - { in: query, name: to, schema: { type: string, format: date } }
 *       - { in: query, name: sortBy, schema: { type: string, enum: [outstanding, photographer, unpaidAlbums, oldestDue, collected, lastPaid], default: outstanding } }
 *       - { in: query, name: sortDir, schema: { type: string, enum: [asc, desc], default: desc } }
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/PerPage'
 *     responses:
 *       200: { description: Photographer dues with pagination meta. }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 */
router.get('/photographers', asyncHandler(ctrl.listPhotographerDues))
router.get('/summary', asyncHandler(ctrl.getSummary))
router.get('/users/:userId', asyncHandler(ctrl.getUserDues))

/**
 * @openapi
 * /v1/admin/platform-dues/{id}/waive:
 *   post:
 *     tags: [Admin]
 *     summary: Waive (write off) an outstanding platform due
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string, format: uuid }
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               reason: { type: string }
 *     responses:
 *       200: { description: Due waived. }
 *       404: { description: Due not found or already resolved. }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 */
router.post('/:id/waive', adminWriteLimiter, requireSuperAdmin, asyncHandler(ctrl.waiveDue))

export default router
