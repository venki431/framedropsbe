/**
 * Admin Platform Dues Controller — `/v1/admin/platform-dues/*`.
 */

import * as service from '../services/platformDues.service.js'
import * as R from '../../utils/response.js'

const REASON_MAX = 500

export async function listDues(req, res) {
  const result = await service.listDues(req.query)
  if (result.error) return R.error(res, result.error, result.status || 400)
  return R.success(res, result.data, 'Platform dues fetched', { meta: result.meta })
}

export async function listPhotographerDues(req, res) {
  const result = await service.listPhotographerDues(req.query)
  if (result.error) return R.error(res, result.error, result.status || 400)
  return R.success(res, result.data, 'Photographer dues fetched', { meta: result.meta })
}

export async function getSummary(req, res) {
  const result = await service.getSummary({ from: req.query.from, to: req.query.to })
  if (result.error) return R.error(res, result.error, result.status || 400)
  return R.success(res, result.data, 'Platform dues summary')
}

export async function getUserDues(req, res) {
  const result = await service.getUserDues(req.params.userId)
  if (result.error) return R.error(res, result.error, result.status || 400)
  return R.success(res, result.data, 'Platform dues for user')
}

export async function waiveDue(req, res) {
  const raw = req.body?.reason
  const reason = typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, REASON_MAX) : null
  const result = await service.waiveDue(req.params.id, req.adminUser || req.user, req.ip, reason)
  if (result.error) return R.error(res, result.error, result.status || 400)
  return R.success(res, result.data, 'Platform due waived')
}
