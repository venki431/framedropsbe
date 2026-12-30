/**
 * Admin Platform Dues Repository — read models for the Finance → Dues screen.
 *
 * Every monetary figure that represents "what a photographer owes now" comes
 * from `outstandingDuesCtes` (per-client bracket pricing), the same CTEs the
 * Wallets screen uses, so the two screens can never disagree. Per-row amounts
 * are the frozen per-album fee stored on each due.
 */

import { query } from '../../config/db.js'
import { outstandingDuesCtes } from '../../repositories/platformDue.repository.js'

const SORT_COLUMNS = {
  createdAt:    'b.created_at',
  amount:       'b.amount',
  status:       'b.status',
  photographer: 'LOWER(b.photographer_name)',
  album:        'LOWER(b.album_name)',
  client:       'LOWER(b.client_name)',
  ageDays:      'b.age_days',
  resolvedAt:   'COALESCE(b.paid_at, b.waived_at)',
}

export const DUE_SORT_KEYS = Object.keys(SORT_COLUMNS)

function escapeLike(term) {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

// Clients with at least one paid AND at least one unpaid album due.
const PARTIAL_CLIENTS_CTE = `
  partial_clients AS (
    SELECT user_id, client_id
      FROM platform_dues
     WHERE client_id IS NOT NULL
     GROUP BY user_id, client_id
    HAVING bool_or(status = 'unpaid') AND bool_or(status = 'paid')
  )`

function baseDuesCte(overdueIdx) {
  return `
  dues_base AS (
    SELECT d.id, d.user_id, d.album_id, d.client_id, d.amount, d.currency,
           d.status, d.reason, d.created_at, d.updated_at,
           d.paid_at, d.paid_via, d.paid_reference_id,
           d.waived_at, d.waived_by, d.waived_reason,
           u.name         AS photographer_name,
           u.email        AS photographer_email,
           u.phone_number AS photographer_phone,
           a.name         AS album_name,
           a.image_count  AS album_image_count,
           c.name         AS client_name,
           t.razorpay_order_id   AS paid_razorpay_order_id,
           t.razorpay_payment_id AS paid_razorpay_payment_id,
           wu.name        AS waived_by_name,
           FLOOR(EXTRACT(EPOCH FROM (COALESCE(d.paid_at, d.waived_at, now()) - d.created_at)) / 86400)::int AS age_days,
           (d.status = 'unpaid' AND d.created_at < now() - make_interval(days => $${overdueIdx}::int)) AS is_overdue,
           (pc.user_id IS NOT NULL) AS is_partially_paid_client
      FROM platform_dues d
      LEFT JOIN users        u  ON u.id  = d.user_id
      LEFT JOIN albums       a  ON a.id  = d.album_id
      LEFT JOIN clients      c  ON c.id  = d.client_id
      LEFT JOIN transactions t  ON t.id  = d.paid_reference_id
      LEFT JOIN users        wu ON wu.id = d.waived_by
      LEFT JOIN partial_clients pc ON pc.user_id = d.user_id AND pc.client_id = d.client_id
  )`
}

/**
 * Paginated, filtered, sorted due rows. Returns { rows, total }.
 *
 * filters: { search, status, dueStatus, userId, dateField, from, toExclusive,
 *            sortBy, sortDir, limit, offset, overdueDays }
 */
export async function listDues(filters, client) {
  const executor = client || { query: (t, p) => query(t, p) }
  const params = [filters.overdueDays]
  const where = []

  if (filters.status) {
    params.push(filters.status)
    where.push(`b.status = $${params.length}`)
  }
  if (filters.dueStatus === 'overdue') where.push('b.is_overdue')
  if (filters.dueStatus === 'current') where.push(`b.status = 'unpaid' AND NOT b.is_overdue`)
  if (filters.dueStatus === 'partial') where.push('b.is_partially_paid_client')
  if (filters.userId) {
    params.push(filters.userId)
    where.push(`b.user_id = $${params.length}`)
  }
  if (filters.from && filters.toExclusive && filters.dateField) {
    const column = filters.dateField === 'resolved'
      ? 'COALESCE(b.paid_at, b.waived_at)'
      : 'b.created_at'
    params.push(filters.from); const fromIdx = params.length
    params.push(filters.toExclusive); const toIdx = params.length
    where.push(`${column} >= $${fromIdx} AND ${column} < $${toIdx}`)
  }
  if (filters.search) {
    params.push(`%${escapeLike(filters.search)}%`)
    const s = `$${params.length}`
    where.push(`(
      b.photographer_name ILIKE ${s} OR b.photographer_email ILIKE ${s} OR
      b.photographer_phone ILIKE ${s} OR b.album_name ILIKE ${s} OR
      b.client_name ILIKE ${s} OR b.id::text ILIKE ${s} OR
      b.user_id::text ILIKE ${s} OR b.album_id::text ILIKE ${s} OR
      b.paid_reference_id::text ILIKE ${s} OR
      b.paid_razorpay_order_id ILIKE ${s} OR b.paid_razorpay_payment_id ILIKE ${s}
    )`)
  }

  const sortColumn = SORT_COLUMNS[filters.sortBy] || SORT_COLUMNS.createdAt
  const sortDir = filters.sortDir === 'asc' ? 'ASC' : 'DESC'
  params.push(filters.limit); const limIdx = params.length
  params.push(filters.offset); const offIdx = params.length

  const { rows } = await executor.query(
    `WITH ${PARTIAL_CLIENTS_CTE},
     ${baseDuesCte(1)}
     SELECT b.*, COUNT(*) OVER()::int AS total_count
       FROM dues_base b
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY ${sortColumn} ${sortDir} NULLS LAST, b.created_at DESC, b.id DESC
      LIMIT $${limIdx} OFFSET $${offIdx}`,
    params
  )
  return { rows, total: rows[0]?.total_count ?? 0 }
}

const PHOTOGRAPHER_SORT_COLUMNS = {
  outstanding:  'p.outstanding_paise',
  photographer: 'LOWER(p.photographer_name)',
  unpaidAlbums: 'p.unpaid_count',
  oldestDue:    'p.oldest_unpaid_at',
  collected:    'p.collected_paise',
  lastPaid:     'p.last_paid_at',
}

export const PHOTOGRAPHER_SORT_KEYS = Object.keys(PHOTOGRAPHER_SORT_COLUMNS)

/**
 * One row per photographer who has ever had a platform due: what they owe
 * now (per-client bracket pricing — same figure as Wallets), plus collected
 * and waived history. Returns { rows, total }.
 *
 * filters: { search, status: 'outstanding' | 'settled', dueStatus: 'overdue' |
 *            'current' | 'partial', dateField: 'created' | 'resolved', from,
 *            toExclusive, sortBy, sortDir, limit, offset, overdueDays }
 */
export async function listPhotographerDues(filters, client) {
  const executor = client || { query: (t, p) => query(t, p) }
  const params = []
  const ctes = outstandingDuesCtes(params)
  params.push(filters.overdueDays); const odIdx = params.length
  const where = []

  if (filters.status === 'outstanding') where.push('p.unpaid_count > 0')
  if (filters.status === 'settled') where.push('p.unpaid_count = 0')
  if (filters.dueStatus === 'overdue') where.push('p.is_overdue')
  if (filters.dueStatus === 'current') where.push('p.unpaid_count > 0 AND NOT p.is_overdue')
  if (filters.dueStatus === 'partial') where.push('p.partial_client_count > 0')
  if (filters.from && filters.toExclusive && filters.dateField) {
    const column = filters.dateField === 'resolved'
      ? 'COALESCE(d.paid_at, d.waived_at)'
      : 'd.created_at'
    params.push(filters.from); const fromIdx = params.length
    params.push(filters.toExclusive); const toIdx = params.length
    where.push(`EXISTS (SELECT 1 FROM platform_dues d WHERE d.user_id = p.user_id
                        AND ${column} >= $${fromIdx} AND ${column} < $${toIdx})`)
  }
  if (filters.search) {
    params.push(`%${escapeLike(filters.search)}%`)
    const s = `$${params.length}`
    where.push(`(
      p.photographer_name ILIKE ${s} OR p.photographer_email ILIKE ${s} OR
      p.photographer_phone ILIKE ${s} OR p.user_id::text ILIKE ${s} OR
      EXISTS (
        SELECT 1 FROM platform_dues d
          LEFT JOIN transactions t ON t.id = d.paid_reference_id
         WHERE d.user_id = p.user_id
           AND (d.paid_reference_id::text ILIKE ${s} OR t.razorpay_order_id ILIKE ${s}
                OR t.razorpay_payment_id ILIKE ${s})
      )
    )`)
  }

  const sortColumn = PHOTOGRAPHER_SORT_COLUMNS[filters.sortBy] || PHOTOGRAPHER_SORT_COLUMNS.outstanding
  const sortDir = filters.sortDir === 'asc' ? 'ASC' : 'DESC'
  params.push(filters.limit); const limIdx = params.length
  params.push(filters.offset); const offIdx = params.length

  const { rows } = await executor.query(
    `WITH ${ctes},
     ${PARTIAL_CLIENTS_CTE},
     per_user AS (
       SELECT d.user_id,
              COUNT(*) FILTER (WHERE d.status = 'unpaid')::int AS unpaid_count,
              COUNT(DISTINCT d.client_id) FILTER (WHERE d.status = 'unpaid')::int AS unpaid_client_count,
              COUNT(*) FILTER (WHERE d.status = 'paid')::int AS paid_count,
              COALESCE(SUM(d.amount) FILTER (WHERE d.status = 'paid'), 0)::bigint AS collected_paise,
              COALESCE(SUM(d.amount) FILTER (WHERE d.status = 'waived'), 0)::bigint AS waived_paise,
              MIN(d.created_at) FILTER (WHERE d.status = 'unpaid') AS oldest_unpaid_at,
              MAX(d.paid_at) AS last_paid_at
         FROM platform_dues d
        GROUP BY d.user_id
     ),
     photographers AS (
       SELECT pu.*,
              COALESCE(o.outstanding_paise, 0)::bigint AS outstanding_paise,
              (pu.oldest_unpaid_at IS NOT NULL
                AND pu.oldest_unpaid_at < now() - make_interval(days => $${odIdx}::int)) AS is_overdue,
              (SELECT COUNT(*)::int FROM partial_clients pc WHERE pc.user_id = pu.user_id) AS partial_client_count,
              u.name AS photographer_name, u.email AS photographer_email,
              u.phone_number AS photographer_phone,
              w.balance AS wallet_balance
         FROM per_user pu
         LEFT JOIN due_user_outstanding o ON o.user_id = pu.user_id
         LEFT JOIN users   u ON u.id = pu.user_id
         LEFT JOIN wallets w ON w.photographer_id = pu.user_id
     )
     SELECT p.*, COUNT(*) OVER()::int AS total_count
       FROM photographers p
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY ${sortColumn} ${sortDir} NULLS LAST, LOWER(p.photographer_name) ASC, p.user_id
      LIMIT $${limIdx} OFFSET $${offIdx}`,
    params
  )
  return { rows, total: rows[0]?.total_count ?? 0 }
}

/**
 * KPI aggregates. Snapshot figures are "as of now"; period figures use
 * [from, toExclusive) and the equal-length previous window.
 */
export async function getSummary({ overdueDays, period, previousPeriod }, client) {
  const executor = client || { query: (t, p) => query(t, p) }
  const params = []
  const ctes = outstandingDuesCtes(params)
  params.push(overdueDays); const odIdx = params.length
  params.push(period.from); const pf = params.length
  params.push(period.toExclusive); const pt = params.length
  params.push(previousPeriod.from); const ppf = params.length
  params.push(previousPeriod.toExclusive); const ppt = params.length

  const { rows } = await executor.query(
    `WITH ${ctes},
     ${PARTIAL_CLIENTS_CTE}
     SELECT
       (SELECT COALESCE(SUM(outstanding_paise), 0)::bigint FROM due_user_outstanding) AS outstanding_paise,
       (SELECT COUNT(DISTINCT user_id)::int FROM platform_dues WHERE status = 'unpaid') AS users_with_dues,
       (SELECT COUNT(*)::int FROM platform_dues WHERE status = 'unpaid') AS unpaid_count,
       (SELECT COALESCE(SUM(amount_paise), 0)::bigint FROM due_priced_groups
         WHERE oldest_due_at < now() - make_interval(days => $${odIdx}::int)) AS overdue_paise,
       (SELECT COUNT(*)::int FROM platform_dues
         WHERE status = 'unpaid' AND created_at < now() - make_interval(days => $${odIdx}::int)) AS overdue_count,
       (SELECT COUNT(DISTINCT user_id)::int FROM platform_dues
         WHERE status = 'unpaid' AND created_at < now() - make_interval(days => $${odIdx}::int)) AS overdue_users,
       (SELECT COUNT(*)::int FROM partial_clients) AS partial_client_count,
       (SELECT COALESCE(SUM(g.amount_paise), 0)::bigint
          FROM due_priced_groups g
          JOIN partial_clients pc ON pc.user_id = g.user_id AND pc.client_id = g.client_id) AS partial_outstanding_paise,
       (SELECT COALESCE(SUM(amount), 0)::bigint FROM platform_dues WHERE status = 'paid') AS collected_all_time_paise,
       (SELECT COALESCE(SUM(amount), 0)::bigint FROM platform_dues
         WHERE status = 'paid' AND paid_at >= $${pf} AND paid_at < $${pt}) AS collected_period_paise,
       (SELECT COUNT(*)::int FROM platform_dues
         WHERE status = 'paid' AND paid_at >= $${pf} AND paid_at < $${pt}) AS collected_period_count,
       (SELECT COALESCE(SUM(amount), 0)::bigint FROM platform_dues
         WHERE status = 'paid' AND paid_at >= $${ppf} AND paid_at < $${ppt}) AS collected_previous_paise,
       (SELECT COALESCE(SUM(amount), 0)::bigint FROM platform_dues
         WHERE status = 'waived' AND waived_at >= $${pf} AND waived_at < $${pt}) AS waived_period_paise,
       (SELECT COALESCE(SUM(amount), 0)::bigint FROM platform_dues
         WHERE status = 'waived' AND waived_at >= $${ppf} AND waived_at < $${ppt}) AS waived_previous_paise`,
    params
  )
  return rows[0]
}

/** Outstanding total + priced client groups for one photographer. */
export async function getUserOutstanding(userId, client) {
  const executor = client || { query: (t, p) => query(t, p) }
  const params = []
  const ctes = outstandingDuesCtes(params)
  params.push(userId); const uIdx = params.length
  const { rows } = await executor.query(
    `WITH ${ctes}
     SELECT g.client_id, g.group_key, g.images, g.amount_paise, g.oldest_due_at,
            c.name AS client_name,
            (SELECT COUNT(*)::int FROM platform_dues d2
              WHERE d2.user_id = g.user_id AND d2.status = 'unpaid'
                AND COALESCE(d2.client_id::text, 'due:' || d2.id::text) = g.group_key) AS album_count
       FROM due_priced_groups g
       LEFT JOIN clients c ON c.id = g.client_id
      WHERE g.user_id = $${uIdx}
      ORDER BY g.oldest_due_at ASC`,
    params
  )
  return rows
}

export async function getUserProfile(userId, client) {
  const executor = client || { query: (t, p) => query(t, p) }
  const { rows } = await executor.query(
    `SELECT u.id, u.name, u.email, u.phone_number, u.studio_name, u.created_at,
            w.balance AS wallet_balance
       FROM users u
       LEFT JOIN wallets w ON w.photographer_id = u.id
      WHERE u.id = $1`,
    [userId]
  )
  return rows[0] || null
}

/**
 * Flow-1 (photographer → platform) payment history, with how many dues each
 * transaction cleared. Excludes agreement-credit purchases (not dues-related).
 */
export async function getUserPaymentHistory(userId, { limit = 50 } = {}, client) {
  const executor = client || { query: (t, p) => query(t, p) }
  const { rows } = await executor.query(
    `SELECT t.id, t.amount, t.currency, t.status, t.created_at, t.updated_at,
            t.razorpay_order_id, t.razorpay_payment_id, t.client_id,
            t.metadata->>'payment_method' AS payment_method,
            c.name AS client_name,
            (SELECT COUNT(*)::int FROM platform_dues d WHERE d.paid_reference_id = t.id) AS dues_cleared,
            (SELECT COALESCE(SUM(d.amount), 0)::bigint FROM platform_dues d WHERE d.paid_reference_id = t.id) AS dues_cleared_paise
       FROM transactions t
       LEFT JOIN clients c ON c.id = t.client_id
      WHERE t.user_id = $1
        AND COALESCE(t.metadata->>'kind', '') <> 'agreement_credits'
      ORDER BY t.created_at DESC
      LIMIT $2`,
    [userId, limit]
  )
  return rows
}
