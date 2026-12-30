import { Router } from 'express'
import { asyncHandler } from '../../middleware/errorHandler.js'
import * as ctrl from '../controllers/wallets.controller.js'

const router = Router()

/**
 * @openapi
 * /v1/admin/wallets:
 *   get:
 *     tags: [Admin]
 *     summary: List photographer wallets
 *     description: Each row includes `outstandingDues` (paise) — the photographer's unpaid platform dues, priced exactly like Finance → Dues.
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: query, name: search, schema: { type: string }, description: 'Photographer name, email, phone, or ID.' }
 *       - { in: query, name: dues, schema: { type: string, enum: [with, without] }, description: Only wallets with / without outstanding dues. }
 *       - { in: query, name: sortBy, schema: { type: string, enum: [balance, dues, createdAt, photographer], default: balance } }
 *       - { in: query, name: sortDir, schema: { type: string, enum: [asc, desc], default: desc } }
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/PerPage'
 *     responses:
 *       200: { description: Paginated wallets., content: { application/json: { schema: { $ref: '#/components/schemas/ApiSuccess' } } } }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /v1/admin/wallets/{photographerId}/transactions:
 *   get:
 *     tags: [Admin]
 *     summary: List wallet transactions for one photographer
 *     security: [{ BearerAuth: [] }]
 *     parameters:
 *       - { in: path, name: photographerId, required: true, schema: { type: string, format: uuid } }
 *       - $ref: '#/components/parameters/Page'
 *       - $ref: '#/components/parameters/PerPage'
 *     responses:
 *       200: { description: Transactions., content: { application/json: { schema: { allOf: [ { $ref: '#/components/schemas/ApiSuccess' }, { type: object, properties: { data: { type: array, items: { $ref: '#/components/schemas/WalletTransaction' } } } } ] } } } }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *       404: { $ref: '#/components/responses/NotFound' }
 */
router.get('/',                              asyncHandler(ctrl.listWallets))
router.get('/:photographerId/transactions',  asyncHandler(ctrl.getWalletTransactions))

export default router
