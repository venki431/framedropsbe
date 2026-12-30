/**
 * Admin Platform Dues Service — Finance → Dues screen: list/search/filter
 * dues, KPI summary, per-photographer detail, and waive (write-off).
 *
 * A waive is a financial admin action, so it runs inside a transaction with an
 * admin_audit_log entry, mirroring the coupon-admin pattern.
 */

import * as platformDueRepo from '../../repositories/platformDue.repository.js'
import * as duesRepo from '../repositories/platformDues.repository.js'
import * as adminRepo from '../repositories/admin.repository.js'
import { transaction as dbTransaction } from '../../config/db.js'
import { PLATFORM_DUE_OVERDUE_DAYS } from '../../config/pricing.js'
import { resolveReportingDateRange, previousReportingDateRange } from './reportingDateRange.js'

const ALLOWED_STATUS = new Set(['unpaid', 'paid', 'waived'])
const ALLOWED_DUE_STATUS = new Set(['overdue', 'current', 'partial'])
const ALLOWED_DATE_FIELDS = new Set(['created', 'resolved'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SEARCH_MAX = 100

function badRequest(message) {
  return { error: message, status: 400 }
}

function formatDue(r) {
  return {
    id: r.id,
    amount: Number(r.amount),
    currency: r.currency,
    status: r.status,
    reason: r.reason,
    createdAt: r.created_at,
    paidAt: r.paid_at,
    paidVia: r.paid_via || null,
    paidReferenceId: r.paid_reference_id || null,
    paidRazorpayOrderId: r.paid_razorpay_order_id || null,
    paidRazorpayPaymentId: r.paid_razorpay_payment_id || null,
    waivedAt: r.waived_at,
    waivedReason: r.waived_reason || null,
    waivedByName: r.waived_by_name || null,
    ageDays: Number(r.age_days ?? 0),
    isOverdue: Boolean(r.is_overdue),
    isPartiallyPaidClient: Boolean(r.is_partially_paid_client),
    userId: r.user_id,
    photographerName: r.photographer_name || null,
    photographerEmail: r.photographer_email || null,
    photographerPhone: r.photographer_phone || null,
    albumId: r.album_id,
    albumName: r.album_name || null,
    albumImageCount: r.album_image_count == null ? null : Number(r.album_image_count),
    clientId: r.client_id,
    clientName: r.client_name || null,
  }
}

function pageParams(page, perPage) {
  const limit = Math.max(1, Math.min(100, Number.parseInt(perPage, 10) || 20))
  const pageNum = Math.max(1, Number.parseInt(page, 10) || 1)
  return { pageNum, limit, offset: (pageNum - 1) * limit }
}

export async function listDues(raw = {}) {
  const { status, dueStatus, userId, dateField, sortBy, sortDir } = raw
  if (status && !ALLOWED_STATUS.has(status)) return badRequest(`Invalid status filter: ${status}`)
  if (dueStatus && !ALLOWED_DUE_STATUS.has(dueStatus)) return badRequest(`Invalid due status filter: ${dueStatus}`)
  if (userId && !UUID_RE.test(userId)) return badRequest('Invalid user id')
  if (dateField && !ALLOWED_DATE_FIELDS.has(dateField)) return badRequest(`Invalid date field: ${dateField}`)
  if (sortBy && !duesRepo.DUE_SORT_KEYS.includes(sortBy)) return badRequest(`Invalid sort field: ${sortBy}`)
  if (sortDir && sortDir !== 'asc' && sortDir !== 'desc') return badRequest('Invalid sort direction')

  let range = {}
  if (dateField) {
    try {
      range = resolveReportingDateRange(raw.from, raw.to)
    } catch (err) {
      if (err?.status) return badRequest(err.message)
      throw err
    }
  }

  const search = typeof raw.search === 'string' ? raw.search.trim().slice(0, SEARCH_MAX) : ''
  const { pageNum, limit, offset } = pageParams(raw.page, raw.perPage)

  const { rows, total } = await duesRepo.listDues({
    search: search || undefined,
    status: status || undefined,
    dueStatus: dueStatus || undefined,
    userId: userId || undefined,
    dateField: dateField || undefined,
    from: range.from,
    toExclusive: range.toExclusive,
    sortBy, sortDir,
    limit, offset,
    overdueDays: PLATFORM_DUE_OVERDUE_DAYS,
  })

  return {
    data: rows.map(formatDue),
    meta: { total, page: pageNum, perPage: limit, totalPages: Math.ceil(total / limit) || 1 },
  }
}

const ALLOWED_PHOTOGRAPHER_STATUS = new Set(['outstanding', 'settled'])

export async function listPhotographerDues(raw = {}) {
  const { status, dueStatus, dateField, sortBy, sortDir } = raw
  if (status && !ALLOWED_PHOTOGRAPHER_STATUS.has(status)) return badRequest(`Invalid status filter: ${status}`)
  if (dueStatus && !ALLOWED_DUE_STATUS.has(dueStatus)) return badRequest(`Invalid due status filter: ${dueStatus}`)
  if (dateField && !ALLOWED_DATE_FIELDS.has(dateField)) return badRequest(`Invalid date field: ${dateField}`)
  if (sortBy && !duesRepo.PHOTOGRAPHER_SORT_KEYS.includes(sortBy)) return badRequest(`Invalid sort field: ${sortBy}`)
  if (sortDir && sortDir !== 'asc' && sortDir !== 'desc') return badRequest('Invalid sort direction')

  let range = {}
  if (dateField) {
    try {
      range = resolveReportingDateRange(raw.from, raw.to)
    } catch (err) {
      if (err?.status) return badRequest(err.message)
      throw err
    }
  }

  const search = typeof raw.search === 'string' ? raw.search.trim().slice(0, SEARCH_MAX) : ''
  const { pageNum, limit, offset } = pageParams(raw.page, raw.perPage)

  const { rows, total } = await duesRepo.listPhotographerDues({
    search: search || undefined,
    status: status || undefined,
    dueStatus: dueStatus || undefined,
    dateField: dateField || undefined,
    from: range.from,
    toExclusive: range.toExclusive,
    sortBy, sortDir,
    limit, offset,
    overdueDays: PLATFORM_DUE_OVERDUE_DAYS,
  })

  return {
    data: rows.map(r => ({
      userId: r.user_id,
      photographerName: r.photographer_name || null,
      photographerEmail: r.photographer_email || null,
      photographerPhone: r.photographer_phone || null,
      outstandingPaise: Number(r.outstanding_paise),
      unpaidAlbums: r.unpaid_count,
      unpaidClients: r.unpaid_client_count,
      oldestUnpaidAt: r.oldest_unpaid_at,
      isOverdue: Boolean(r.is_overdue),
      partialClients: r.partial_client_count,
      paidAlbums: r.paid_count,
      collectedPaise: Number(r.collected_paise),
      waivedPaise: Number(r.waived_paise),
      lastPaidAt: r.last_paid_at,
      walletBalance: r.wallet_balance == null ? null : Number(r.wallet_balance),
    })),
    meta: { total, page: pageNum, perPage: limit, totalPages: Math.ceil(total / limit) || 1 },
  }
}

export async function getSummary(raw = {}) {
  let period
  try {
    period = resolveReportingDateRange(raw.from, raw.to)
  } catch (err) {
    if (err?.status) return badRequest(err.message)
    throw err
  }
  const r = await duesRepo.getSummary({
    overdueDays: PLATFORM_DUE_OVERDUE_DAYS,
    period,
    previousPeriod: previousReportingDateRange(period),
  })
  return {
    data: {
      overdueDays: PLATFORM_DUE_OVERDUE_DAYS,
      snapshot: {
        outstandingPaise: Number(r.outstanding_paise),
        usersWithDues: r.users_with_dues,
        unpaidCount: r.unpaid_count,
        overduePaise: Number(r.overdue_paise),
        overdueCount: r.overdue_count,
        overdueUsers: r.overdue_users,
        partialClientCount: r.partial_client_count,
        partialOutstandingPaise: Number(r.partial_outstanding_paise),
        collectedAllTimePaise: Number(r.collected_all_time_paise),
      },
      period: {
        collectedPaise: Number(r.collected_period_paise),
        collectedCount: r.collected_period_count,
        waivedPaise: Number(r.waived_period_paise),
      },
      previousPeriod: {
        collectedPaise: Number(r.collected_previous_paise),
        waivedPaise: Number(r.waived_previous_paise),
      },
    },
  }
}

export async function getUserDues(userId) {
  if (typeof userId !== 'string' || !UUID_RE.test(userId)) return badRequest('Invalid user id')
  const profile = await duesRepo.getUserProfile(userId)
  if (!profile) return { error: 'User not found', status: 404 }

  const [groups, dues, payments] = await Promise.all([
    duesRepo.getUserOutstanding(userId),
    duesRepo.listDues({
      userId, limit: 100, offset: 0, sortBy: 'createdAt', sortDir: 'desc',
      overdueDays: PLATFORM_DUE_OVERDUE_DAYS,
    }),
    duesRepo.getUserPaymentHistory(userId, { limit: 50 }),
  ])

  const outstandingPaise = groups.reduce((sum, g) => sum + Number(g.amount_paise), 0)
  return {
    data: {
      user: {
        id: profile.id,
        name: profile.name,
        email: profile.email,
        phone: profile.phone_number || null,
        studioName: profile.studio_name || null,
        walletBalance: profile.wallet_balance == null ? null : Number(profile.wallet_balance),
        createdAt: profile.created_at,
      },
      outstandingPaise,
      overdueDays: PLATFORM_DUE_OVERDUE_DAYS,
      clients: groups.map(g => ({
        clientId: g.client_id,
        clientName: g.client_name || null,
        images: Number(g.images),
        albumCount: g.album_count,
        amountPaise: Number(g.amount_paise),
        oldestDueAt: g.oldest_due_at,
      })),
      dues: dues.rows.map(formatDue),
      duesTotal: dues.total,
      payments: payments.map(p => ({
        id: p.id,
        amount: Number(p.amount),
        currency: p.currency,
        status: p.status,
        paymentMethod: p.payment_method || null,
        clientId: p.client_id,
        clientName: p.client_name || null,
        razorpayOrderId: p.razorpay_order_id || null,
        razorpayPaymentId: p.razorpay_payment_id || null,
        duesCleared: p.dues_cleared,
        duesClearedPaise: Number(p.dues_cleared_paise),
        createdAt: p.created_at,
        updatedAt: p.updated_at,
      })),
    },
  }
}

export async function waiveDue(dueId, adminUser, ip, reason) {
  if (!adminUser?.id) return { error: 'Admin identity required', status: 401 }
  if (typeof dueId !== 'string' || !UUID_RE.test(dueId)) return badRequest('Invalid due id')

  const result = await dbTransaction(async (client) => {
    const waived = await platformDueRepo.waiveDue(
      dueId,
      { waivedBy: adminUser.id, waivedReason: reason || null },
      client
    )
    if (!waived) return null // not found OR not in 'unpaid' state

    await adminRepo.insertAuditLog({
      adminId: adminUser.id,
      action: 'platform_due.waive',
      targetType: 'platform_due',
      targetId: dueId,
      details: {
        amount: waived.amount,
        userId: waived.user_id,
        albumId: waived.album_id,
        reason: reason || null,
      },
      ipAddress: ip,
    }, client)
    return waived
  })

  if (!result) {
    return { error: 'Due not found or already resolved', status: 404 }
  }
  return { data: { id: result.id, status: result.status } }
}
