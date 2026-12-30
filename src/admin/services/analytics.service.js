/**
 * Admin Analytics Service — formats raw repo rows into the exact shapes
 * the frontend `analytics.service.ts` expects (camelCase, paise on the
 * wire, padded buckets).
 *
 * Cache TTLs match the plan:
 *   - heavy / full-table-scan endpoints: 60–300s
 *   - paginated/searched endpoints: no cache
 */

import * as repo from '../repositories/analytics.repository.js'
import { withCache, cacheKey } from './analyticsCache.js'
import { describeGatewayFailure, describeStoredFailure } from '../../payments/failureReasons.js'
import {
  previousReportingDateRange,
  resolveReportingDateRange,
} from './reportingDateRange.js'

const STORAGE_TOTAL_GB = Number(process.env.STORAGE_TOTAL_GB || 500)
const DAY_MS = 24 * 60 * 60 * 1000

function defaultRange(from, to) {
  const range = resolveReportingDateRange(from, to)
  return { from: range.from, to: range.toExclusive }
}

function pickFields(row, fields) {
  return Object.fromEntries(
    Object.entries(fields).map(([name, key]) => [name, Number(row[key] ?? 0)]),
  )
}

function formatMonthLabel(d) {
  return new Date(d).toLocaleDateString('en-US', {
    timeZone: 'Asia/Kolkata',
    month: 'short',
    year: '2-digit',
  })
}

// Pad a 14-day daily series so the FE always gets 14 slots.
function padSparkline(rows, days = 14) {
  const map = new Map(rows.map((r) => [new Date(r.date).toISOString().slice(0, 10), Number(r.value)]))
  const out = []
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date()
    d.setDate(d.getDate() - i)
    out.push(map.get(d.toISOString().slice(0, 10)) || 0)
  }
  return out
}

// ─── A. Dashboard KPIs ─────────────────────────────────────────────────────

export async function getDashboardKpis(params = {}) {
  const { from, to } = defaultRange(params.from, params.to)
  return withCache(
    cacheKey('dashboard-kpis', { from: from.toISOString(), to: to.toISOString() }),
    async () => {
      const previous = previousReportingDateRange({ from, toExclusive: to })
      const prevFrom = previous.from
      const prevTo = previous.toExclusive

      const [
        revenue, prevRevenue,
        activeUsers,
        onlineNow,
        photos, prevPhotos,
        userCounts,
        storageBytes,
        spark,
      ] = await Promise.all([
        repo.getKpiTotalRevenuePaise(from, to),
        repo.getKpiTotalRevenuePaise(prevFrom, prevTo),
        repo.getKpiActiveUsers(30),
        repo.getKpiOnlineNow(5),
        repo.getKpiPhotosUploaded(from, to),
        repo.getKpiPhotosUploaded(prevFrom, prevTo),
        repo.getKpiUserCounts(),
        repo.getKpiStorageBytes(),
        repo.getSparklineSeries(),
      ])

      const free = userCounts.free_users || 0
      const paid = userCounts.paid_users || 0
      const totalU = userCounts.total_users || 0
      const conversion = totalU > 0 ? Math.round((paid / totalU) * 100 * 10) / 10 : 0
      const freePct = totalU > 0 ? Math.round((free / totalU) * 100) : 0
      const paidPct = totalU > 0 ? Math.round((paid / totalU) * 100) : 0

      const usedGb = +(storageBytes / 1024 / 1024 / 1024).toFixed(1)
      const storagePct = STORAGE_TOTAL_GB > 0 ? +((usedGb / STORAGE_TOTAL_GB) * 100).toFixed(1) : 0

      const trend = (delta) => (delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat')
      const pct = (curr, prev) => (prev > 0 ? +(((curr - prev) / prev) * 100).toFixed(1) : undefined)

      return [
        {
          label: 'Total Revenue',
          value: revenue,
          previousValue: prevRevenue,
          changePercent: pct(revenue, prevRevenue),
          trend: trend(revenue - prevRevenue),
          sparkline: padSparkline(spark.revenue),
          icon: 'mdi-currency-inr',
          color: 'success',
          format: 'currency',
        },
        {
          label: 'Active Users',
          value: activeUsers,
          changePercent: 0,
          trend: 'flat',
          sparkline: padSparkline(spark.users),
          icon: 'mdi-account-check',
          color: 'primary',
          format: 'number',
          subtitle: `${activeUsers} active in last 30d`,
        },
        {
          label: 'Online Now',
          value: onlineNow,
          sparkline: [],
          icon: 'mdi-circle-medium',
          color: onlineNow > 0 ? 'success' : 'primary',
          format: 'number',
          subtitle: 'Last 5 minutes · live presence',
        },
        {
          label: 'Images Uploaded',
          value: photos,
          previousValue: prevPhotos,
          changePercent: pct(photos, prevPhotos),
          trend: trend(photos - prevPhotos),
          sparkline: padSparkline(spark.uploads),
          icon: 'mdi-cloud-upload',
          color: 'info',
          format: 'number',
        },
        {
          label: 'Free vs Paid',
          value: `${freePct}% / ${paidPct}%`,
          changePercent: 0,
          trend: 'flat',
          sparkline: padSparkline(spark.users),
          icon: 'mdi-account-switch',
          color: 'warning',
          subtitle: `${free} free / ${paid} paid`,
        },
        {
          label: 'Conversion Rate',
          value: conversion,
          changePercent: 0,
          trend: 'flat',
          sparkline: padSparkline(spark.users),
          icon: 'mdi-trending-up',
          color: 'success',
          format: 'percent',
        },
        {
          label: 'Storage Used',
          value: `${usedGb} GB`,
          changePercent: 0,
          trend: 'flat',
          sparkline: padSparkline(spark.uploads),
          icon: 'mdi-database',
          color: 'secondary',
          subtitle: `${usedGb} GB / ${STORAGE_TOTAL_GB} GB (${storagePct}%)`,
        },
      ]
    },
    { ttlMs: 60_000 },
  )
}

// ─── B. Top clients ────────────────────────────────────────────────────────

export async function getTopClients(params = {}) {
  const { from, to } = defaultRange(params.from, params.to)
  const explicitRange = Boolean(params.from || params.to)
  return withCache(
    cacheKey('top-clients', explicitRange ? { from: from.toISOString(), to: to.toISOString() } : {}),
    () => explicitRange ? repo.getTopClients(7, from, to) : repo.getTopClients(7),
    { ttlMs: 300_000 },
  )
}

// ─── C. Revenue timeseries ─────────────────────────────────────────────────

export async function getRevenueTimeSeries(params = {}) {
  const { from, to } = defaultRange(params.from, params.to)
  return withCache(
    cacheKey('revenue-timeseries', { from: from.toISOString(), to: to.toISOString() }),
    async () => {
      const [daily, monthly] = await Promise.all([
        repo.getRevenueDaily(from, to),
        params.from || params.to
          ? repo.getRevenueMonthlyRange(from, to)
          : repo.getRevenueMonthly(12),
      ])
      return {
        daily: daily.map((p) => ({ date: new Date(p.date).toISOString().slice(0, 10), value: Number(p.value) })),
        monthly: monthly.map((p) => ({ date: formatMonthLabel(p.date), value: Number(p.value) })),
      }
    },
    { ttlMs: 60_000 },
  )
}

// ─── D. User growth ────────────────────────────────────────────────────────

export async function getUserGrowth(params = {}) {
  const explicitRange = Boolean(params.from || params.to)
  const { from, to } = defaultRange(params.from, params.to)
  return withCache(
    cacheKey('user-growth', explicitRange ? { from: from.toISOString(), to: to.toISOString() } : {}),
    async () => {
      const rows = explicitRange
        ? await repo.getUserGrowth12Months(from, to)
        : await repo.getUserGrowth12Months()
      return {
        labels:      rows.map((r) => formatMonthLabel(r.m)),
        totalUsers:  rows.map((r) => Number(r.total_users)),
        newUsers:    rows.map((r) => Number(r.new_users)),
        activeUsers: rows.map((r) => Number(r.active_users)),
      }
    },
    { ttlMs: 300_000 },
  )
}

// ─── E. Upload volume ──────────────────────────────────────────────────────

export async function getImageUploads(params = {}) {
  const explicitRange = Boolean(params.from || params.to)
  const { from, to } = defaultRange(params.from, params.to)
  return withCache(
    cacheKey('upload-volume', explicitRange ? { from: from.toISOString(), to: to.toISOString() } : {}),
    async () => {
      const rows = explicitRange
        ? await repo.getUploadVolume12Months(from, to)
        : await repo.getUploadVolume12Months()
      return {
        labels: rows.map((r) => formatMonthLabel(r.m)),
        uploads: rows.map((r) => Number(r.uploads)),
      }
    },
    { ttlMs: 300_000 },
  )
}

// ─── F. Album trends ───────────────────────────────────────────────────────

export async function getAlbumTrends(params = {}) {
  const explicitRange = Boolean(params.from || params.to)
  const { from, to } = defaultRange(params.from, params.to)
  return withCache(
    cacheKey('album-trends', explicitRange ? { from: from.toISOString(), to: to.toISOString() } : {}),
    async () => {
      const rows = explicitRange
        ? await repo.getAlbumTrends12Months(from, to)
        : await repo.getAlbumTrends12Months()
      return {
        labels:    rows.map((r) => formatMonthLabel(r.m)),
        created:   rows.map((r) => Number(r.created)),
        completed: rows.map((r) => Number(r.completed)),
      }
    },
    { ttlMs: 300_000 },
  )
}

// ─── G. Payment success ────────────────────────────────────────────────────

export async function getPaymentSuccess(params = {}) {
  const explicitRange = Boolean(params.from || params.to)
  const { from, to } = defaultRange(params.from, params.to)
  return withCache(
    cacheKey('payment-success', explicitRange ? { from: from.toISOString(), to: to.toISOString() } : {}),
    async () => {
      const rows = explicitRange
        ? await repo.getPaymentSuccess12Months(from, to)
        : await repo.getPaymentSuccess12Months()
      return {
        labels:  rows.map((r) => formatMonthLabel(r.m)),
        success: rows.map((r) => Number(r.success)),
        failed:  rows.map((r) => Number(r.failed)),
      }
    },
    { ttlMs: 60_000 },
  )
}

// ─── H. User segment counts ────────────────────────────────────────────────

export async function getUserSegmentCounts() {
  return withCache(
    cacheKey('user-segments'),
    async () => {
      const r = await repo.getUserSegmentCounts()
      return {
        new:       Number(r.new_count ?? 0),
        active:    Number(r.active ?? 0),
        inactive:  Number(r.inactive ?? 0),
        converted: Number(r.converted ?? 0),
        total:     Number(r.total ?? 0),
      }
    },
    { ttlMs: 300_000 },
  )
}

// ─── I. User intelligence (paginated, no cache) ───────────────────────────

export async function getUserIntelligence(params = {}) {
  const { rows, total } = await repo.listUserIntelligence(params)
  // Denominator is the per-first-client trial cap. Legacy column name
  // `freeImageLimit` is kept on the response shape so the admin FE table
  // doesn't break — the value just reflects the new system now.
  const TRIAL_LIMIT = Number(process.env.TRIAL_IMAGE_LIMIT || 3000)
  const data = rows.map((r) => {
    const used = Number(r.lifetime_uploads ?? 0)
    const usagePercent = Math.min(100, Math.round((used / Math.max(1, TRIAL_LIMIT)) * 100))
    const conversionStatus = r.is_paid ? 'paid' : 'free'
    // segment derived per user (matches H rules approximately)
    const createdMs = new Date(r.created_at).getTime()
    const lastMs = r.last_activity ? new Date(r.last_activity).getTime() : 0
    const now = Date.now()
    let segment
    if (now - createdMs <= 30 * DAY_MS) segment = 'new'
    else if (r.is_paid) segment = 'converted'
    else if (lastMs >= now - 30 * DAY_MS) segment = 'active'
    else segment = 'inactive'

    return {
      id: r.id,
      name: r.name,
      email: r.email,
      segment,
      totalImagesUsed: used,
      freeImageLimit: TRIAL_LIMIT,
      usagePercent,
      lastActivity: r.last_activity ? new Date(r.last_activity).toISOString() : new Date(0).toISOString(),
      conversionStatus,
      createdAt: new Date(r.created_at).toISOString(),
      revenue: Number(r.revenue ?? 0), // paise
      albumCount: Number(r.album_count ?? 0),
    }
  })

  // Apply post-filters that require the derived `segment` / `conversionStatus`
  let filtered = data
  if (params.segment && params.segment !== 'all') {
    filtered = filtered.filter((u) => u.segment === params.segment)
  }
  if (params.filter === 'nearing_limit') {
    filtered = filtered.filter((u) => u.usagePercent >= 80 && u.conversionStatus === 'free')
  } else if (params.filter === 'paid') {
    filtered = filtered.filter((u) => u.conversionStatus === 'paid')
  } else if (params.filter === 'inactive') {
    filtered = filtered.filter((u) => u.segment === 'inactive')
  }

  return { data: filtered, total: filtered.length === data.length ? total : filtered.length }
}

// ─── J. Revenue breakdown ──────────────────────────────────────────────────

export async function getRevenueBreakdown(params = {}) {
  const explicitRange = Boolean(params.from || params.to)
  const { from, to } = defaultRange(params.from, params.to)
  return withCache(
    cacheKey('revenue-breakdown', explicitRange ? { from: from.toISOString(), to: to.toISOString() } : {}),
    async () => {
      const [daily, monthly, yearly] = await Promise.all([
        explicitRange
          ? repo.getRevenueBreakdownDaily(30, from, to)
          : repo.getRevenueBreakdownDaily(30),
        explicitRange
          ? repo.getRevenueBreakdownMonthly(12, from, to)
          : repo.getRevenueBreakdownMonthly(12),
        explicitRange
          ? repo.getRevenueBreakdownYearly(3, from, to)
          : repo.getRevenueBreakdownYearly(3),
      ])
      return {
        daily: daily.map((r) => ({
          date: new Date(r.d).toISOString().slice(0, 10),
          revenue: Number(r.revenue),
          transactions: Number(r.transactions),
        })),
        monthly: monthly.map((r) => ({
          month: formatMonthLabel(r.d),
          revenue: Number(r.revenue),
          transactions: Number(r.transactions),
        })),
        yearly: yearly.map((r) => ({
          year: String(new Date(r.d).getFullYear()),
          revenue: Number(r.revenue),
          transactions: Number(r.transactions),
        })),
      }
    },
    { ttlMs: 120_000 },
  )
}

// ─── K. Revenue by client ──────────────────────────────────────────────────

export async function getRevenueByClient(params = {}) {
  const explicitRange = Boolean(params.from || params.to)
  const { from, to } = defaultRange(params.from, params.to)
  return withCache(
    cacheKey('revenue-by-client', explicitRange ? { from: from.toISOString(), to: to.toISOString() } : {}),
    async () => {
      const rows = explicitRange
        ? await repo.getRevenueByClient(10, from, to)
        : await repo.getRevenueByClient(10)
      return rows.map((r) => ({
        clientId: r.client_id,
        clientName: r.client_name,
        totalRevenue: Number(r.total_revenue),
        albumCount: Number(r.album_count),
        paymentCount: Number(r.payment_count),
      }))
    },
    { ttlMs: 300_000 },
  )
}

// ─── L. Top Flow-1 transactions (rendered as "Revenue by Album" in admin UI) ─

export async function getRevenueByAlbum(params = {}) {
  const explicitRange = Boolean(params.from || params.to)
  const { from, to } = defaultRange(params.from, params.to)
  return withCache(
    cacheKey('revenue-by-album', explicitRange ? { from: from.toISOString(), to: to.toISOString() } : {}),
    async () => {
      const rows = explicitRange
        ? await repo.getRevenueByAlbum(10, from, to)
        : await repo.getRevenueByAlbum(10)
      return rows.map((r) => ({
        transactionId: r.transaction_id,
        createdAt: r.created_at,
        revenue: Number(r.revenue),
        imageCount: Number(r.image_count),
        albumCount: Number(r.album_count),
        photographerName: r.photographer_name,
        clientName: r.client_name,
      }))
    },
    { ttlMs: 300_000 },
  )
}

// ─── M. Revenue metrics (ARPU / conversion / tier distribution) ────────────
//
// Tier buckets aligned to src/config/pricing.js bands:
//   Free      0
//   Starter   1–1000
//   Popular   1001–2000
//   Wedding Pro 2001–3000
//   Enterprise 3000+

function bucketTier(uploads) {
  if (uploads <= 0)    return 'Free'
  if (uploads <= 1000) return 'Starter'
  if (uploads <= 2000) return 'Popular'
  if (uploads <= 3000) return 'Wedding Pro'
  return 'Enterprise'
}

/**
 * Finance-module metric cards. Aggregates every money stream into four card
 * groups so admins read totals instead of summing table rows:
 *
 *   1. Platform earnings — Flow 1 unlocks + Flow 2 platform fees (what we keep)
 *   2. Gross money in     — Flow 1 + Flow 2 gross (total volume through the system)
 *   3. Paid out / payable — completed withdrawals + pending payout queue + wallet liability
 *   4. Net position       — platform earnings − cash paid out, plus failed-payment count
 *
 * All values are paise (FE renders /100). Honors ?from&to like getDashboardKpis,
 * and computes changePercent vs the immediately-preceding equal-length window.
 * wallet_liability is a live balance (current debt owed), so it is shown as-is
 * and excluded from period deltas — it is not a flow within the window.
 */
export async function getFinanceSummary(params = {}) {
  const { from, to } = defaultRange(params.from, params.to)
  return withCache(
    cacheKey('finance-summary', { from: from.toISOString(), to: to.toISOString() }),
    async () => {
      const previous = previousReportingDateRange({ from, toExclusive: to })
      const prevFrom = previous.from
      const prevTo = previous.toExclusive

      const [cur, prev] = await Promise.all([
        repo.getFinanceSummary(from, to),
        repo.getFinanceSummary(prevFrom, prevTo),
      ])

      const platformEarnings = cur.flow1 + cur.flow2_fee
      const prevEarnings = prev.flow1 + prev.flow2_fee
      const grossIn = cur.flow1 + cur.flow2_gross
      const prevGrossIn = prev.flow1 + prev.flow2_gross

      const trend = (delta) => (delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat')
      const pct = (curr, p) => (p > 0 ? +(((curr - p) / p) * 100).toFixed(1) : undefined)
      const inr = (paise) => `₹${(paise / 100).toLocaleString('en-IN')}`

      return [
        {
          label: 'Platform Earnings',
          value: platformEarnings,
          previousValue: prevEarnings,
          changePercent: pct(platformEarnings, prevEarnings),
          trend: trend(platformEarnings - prevEarnings),
          icon: 'mdi-cash-multiple',
          color: 'success',
          format: 'currency',
          subtitle: `${inr(cur.flow1)} unlocks · ${inr(cur.flow2_fee)} fees`,
          hint: 'The money the business actually keeps. It adds two things: what photographers paid us to unlock their albums, plus our commission (the small fee) on every payment a customer made to a photographer. This is the closest number to "profit before costs".',
        },
        {
          label: 'Gross Payment Volume',
          value: grossIn,
          previousValue: prevGrossIn,
          changePercent: pct(grossIn, prevGrossIn),
          trend: trend(grossIn - prevGrossIn),
          icon: 'mdi-arrow-down-bold-circle',
          color: 'info',
          format: 'currency',
          subtitle: `${inr(cur.flow1)} platform · ${inr(cur.flow2_gross)} customer`,
          hint: 'The total amount of money that passed through the platform — everything photographers paid us plus everything customers paid photographers. This is bigger than our earnings because most of it (the photographer\'s share) is only passing through; we forward it on. Think "total transaction volume", not profit.',
        },
        {
          label: 'Paid Out',
          value: cur.withdrawn,
          previousValue: prev.withdrawn,
          changePercent: pct(cur.withdrawn, prev.withdrawn),
          trend: trend(cur.withdrawn - prev.withdrawn),
          icon: 'mdi-arrow-up-bold-circle',
          color: 'warning',
          format: 'currency',
          subtitle: `${inr(cur.payout_pending)} pending in queue`,
          hint: 'Real cash that has already left the company\'s bank account and reached photographers, as completed withdrawals in this date range. The smaller line below shows payouts still waiting in the queue (requested but not yet sent).',
        },
        {
          label: 'Available Wallet Balance',
          value: cur.wallet_liability,
          changePercent: 0,
          trend: 'flat',
          icon: 'mdi-wallet',
          color: 'secondary',
          format: 'currency',
          subtitle: 'As of now · excludes pending and reserved balances',
          hint: 'Current sum of wallets.balance only. Pending and payment-reserved wallet balances are separate buckets and are not included.',
        },
        {
          label: 'Photographer Net Earnings',
          value: cur.flow2_net,
          previousValue: prev.flow2_net,
          changePercent: pct(cur.flow2_net, prev.flow2_net),
          trend: trend(cur.flow2_net - prev.flow2_net),
          icon: 'mdi-wallet-plus',
          color: 'info',
          format: 'currency',
          subtitle: 'Successful customer payments · net after platform fees',
          hint: 'Sum of client_payments.photographer_net for successful payments in the selected date range. This is separate from wallet balances and payouts.',
        },
        {
          label: 'Failed Payments',
          value: cur.failed_count,
          previousValue: prev.failed_count,
          changePercent: pct(cur.failed_count, prev.failed_count),
          trend: trend(cur.failed_count - prev.failed_count),
          icon: 'mdi-alert-circle',
          color: cur.failed_count > 0 ? 'error' : 'success',
          format: 'number',
          subtitle: 'Flow 1 + Flow 2, in range',
          hint: 'How many payment attempts failed in this date range — both photographer payments to us and customer payments to photographers. A rising count can mean card/bank issues or a checkout problem worth investigating. Lower is better.',
        },
      ]
    },
    { ttlMs: 60_000 },
  )
}

export async function getFinanceKpis(params = {}) {
  const { from, to } = defaultRange(params.from, params.to)
  const previous = previousReportingDateRange({ from, toExclusive: to })
  const [current, prior] = await Promise.all([
    repo.getFinanceKpis(from, to),
    repo.getFinanceKpis(previous.from, previous.toExclusive),
  ])
  const periodFields = {
    platformSuccessCount: 'platform_success_count',
    platformSuccessPaise: 'platform_success_paise',
    platformPendingCount: 'platform_pending_count',
    platformFailedCount: 'platform_failed_count',
    clientSuccessCount: 'client_success_count',
    clientGrossPaise: 'client_gross_paise',
    clientPlatformFeePaise: 'client_platform_fee_paise',
    clientPhotographerNetPaise: 'client_photographer_net_paise',
    clientPendingCount: 'client_pending_count',
    clientFailedCount: 'client_failed_count',
    completedWithdrawalCount: 'completed_withdrawal_count',
    completedWithdrawalPaise: 'completed_withdrawal_paise',
  }
  const snapshotFields = {
    pendingWithdrawalCount: 'pending_withdrawal_count',
    pendingWithdrawalPaise: 'pending_withdrawal_paise',
    walletCount: 'wallet_count',
    walletAvailablePaise: 'wallet_available_paise',
    walletPendingPaise: 'wallet_pending_paise',
    walletReservedPaise: 'wallet_reserved_paise',
  }
  return {
    period: pickFields(current, periodFields),
    previousPeriod: pickFields(prior, periodFields),
    snapshot: pickFields(current, snapshotFields),
  }
}

export async function getManagementKpis(params = {}) {
  const { from, to } = defaultRange(params.from, params.to)
  const previous = previousReportingDateRange({ from, toExclusive: to })
  const [current, prior] = await Promise.all([
    repo.getManagementKpis(from, to),
    repo.getManagementKpis(previous.from, previous.toExclusive),
  ])
  const periodFields = {
    photographersRegistered: 'photographers_registered',
    clientsRegistered: 'clients_registered',
    photographersAuthenticated: 'photographers_authenticated',
    albumsCreated: 'albums_created',
    photosUploaded: 'photos_uploaded',
  }
  const snapshotFields = {
    photographersTotal: 'photographers_total',
    photographersEnabled: 'photographers_enabled',
    photographersDisabled: 'photographers_disabled',
    clientsEnabled: 'clients_enabled',
    albumsTotal: 'albums_total',
    albumsActive: 'albums_active',
    albumsExpiring: 'albums_expiring',
    albumsExpired: 'albums_expired',
    albumsUnknownExpiry: 'albums_unknown_expiry',
    albumsSoftDeleted: 'albums_soft_deleted',
    storageBytes: 'storage_bytes',
  }
  return {
    period: pickFields(current, periodFields),
    previousPeriod: pickFields(prior, periodFields),
    snapshot: pickFields(current, snapshotFields),
  }
}

export async function getRevenueMetrics(params = {}) {
  // When no date range is supplied, return all-time revenue. Otherwise
  // honour the caller's window. We deliberately diverge from defaultRange()
  // here because `paid_users` is counted lifetime (see repo.getRevenueMetrics)
  // and a 90-day window for `totalRevenue` made the two denominators
  // inconsistent (e.g. "1 paid user, ₹0 revenue" for a payment > 90d old).
  const explicitRange = Boolean(params.from || params.to)
  const { from, to } = explicitRange
    ? defaultRange(params.from, params.to)
    : { from: null, to: null }
  const rangeKey = explicitRange
    ? { from: from.toISOString(), to: to.toISOString() }
    : { range: 'all-time' }
  return withCache(
    cacheKey('revenue-metrics', rangeKey),
    async () => {
      const [m, hist] = await Promise.all([
        repo.getRevenueMetrics(from, to),
        repo.getLifetimeUploadsHistogram(),
      ])

      const totalRevenue   = Number(m.total_revenue ?? 0)
      const totalPaidUsers = Number(m.total_paid ?? 0)
      const totalPhoto     = Number(m.total_photographers ?? 0)
      const totalFreeUsers = Math.max(0, totalPhoto - totalPaidUsers)
      const arpu = totalPaidUsers > 0 ? Math.round(totalRevenue / totalPaidUsers) : 0
      const conversionRate = totalPhoto > 0 ? Math.round((totalPaidUsers / totalPhoto) * 1000) / 10 : 0

      const counts = new Map([
        ['Free', 0], ['Basic', 0], ['Pro', 0], ['Studio', 0], ['Enterprise', 0],
      ])
      for (const u of hist) counts.set(bucketTier(u), (counts.get(bucketTier(u)) || 0) + 1)
      const totalForTiers = hist.length || 1
      const tierDistribution = [...counts.entries()].map(([tier, count]) => ({
        tier,
        count,
        percent: Math.round((count / totalForTiers) * 1000) / 10,
      }))

      return {
        arpu, // paise
        conversionRate,
        totalRevenue, // paise
        totalPaidUsers,
        totalFreeUsers,
        tierDistribution,
      }
    },
    { ttlMs: 300_000 },
  )
}

// ─── N. Album insights (paginated, no cache) ───────────────────────────────

export async function getAlbumInsights(params = {}) {
  const { rows, total } = await repo.listAlbumInsights(params)
  const data = rows.map((r) => {
    const ic = Number(r.image_count ?? 0)
    const sc = Number(r.selected_count ?? 0)
    const engagementScore = ic > 0 ? Math.round((sc / ic) * 100) : 0
    const storageMb = +((Number(r.storage_bytes ?? 0)) / 1024 / 1024).toFixed(1)
    return {
      id: r.id,
      name: r.name,
      photographerName: r.photographer_name || 'Unknown',
      // totalViews / downloads are NOT tracked yet — proxy with selected_count
      // until an album_view_events table lands.
      totalViews: 0,
      downloads: sc,
      engagementScore,
      imageCount: ic,
      storageUsedMb: storageMb,
      createdAt: new Date(r.created_at).toISOString(),
      status: r.status,
    }
  })
  return { data, total }
}

// ─── O. Top albums ─────────────────────────────────────────────────────────

export async function getTopAlbums() {
  return withCache(
    cacheKey('top-albums'),
    async () => {
      const [bySel, byStorage] = await Promise.all([
        repo.getTopAlbumsBySelections(5),
        repo.getTopAlbumsByStorage(5),
      ])
      return {
        // "byViews" name preserved for FE compat — content is selections (closest available).
        byViews: bySel.map((r) => ({
          id: r.id,
          name: r.name,
          photographerName: r.photographer_name || 'Unknown',
          metric: Number(r.selected_count ?? 0),
          metricLabel: 'selections',
        })),
        byStorage: byStorage.map((r) => ({
          id: r.id,
          name: r.name,
          photographerName: r.photographer_name || 'Unknown',
          metric: Math.round((Number(r.storage_bytes ?? 0)) / 1024 / 1024),
          metricLabel: 'MB',
        })),
      }
    },
    { ttlMs: 300_000 },
  )
}

// ─── P. System health ──────────────────────────────────────────────────────

function latencyStatus(ms) {
  if (ms < 200) return 'healthy'
  if (ms < 500) return 'degraded'
  return 'down'
}
function storageStatus(pct) {
  if (pct < 75) return 'ok'
  if (pct < 90) return 'warning'
  return 'critical'
}

// Expected ticks per minute, per worker — used to flag 'lagging' when the
// last heartbeat is older than 2× the interval.
const WORKER_INTERVALS_MS = {
  album_expiry:      6 * 60 * 60 * 1000,    // ALBUM_EXPIRY_CRON default 0 */6 * * *
  r2_orphan_reaper:  7 * 24 * 60 * 60 * 1000, // weekly Sunday 04:00
  r2_reconciliation: 7 * 24 * 60 * 60 * 1000, // weekly Sunday 05:00
  email:             30 * 1000,             // every 30s default
}

export async function getSystemHealth() {
  return withCache(
    cacheKey('system-health'),
    async () => {
      // 4 connections instead of 7: 4 scalar counters folded into one
      // bundle. Latency probe stays separate (must be its own round-trip
      // to be meaningful), as do the two list queries.
      const [scalars, recentFailed, dbMs, workers] = await Promise.all([
        repo.getSystemHealthScalars(),
        repo.getRecentFailedPayments(5),
        repo.getDbLatencyMs(),
        repo.getWorkerHeartbeats(),
      ])
      const failedCount = scalars.failed_payments_24h
      const storageBytes = scalars.storage_bytes
      const emailQ = { pending: scalars.email_pending, dead: scalars.email_dead }
      const pendingWd = scalars.pending_withdrawals

      const usedGb = +(storageBytes / 1024 / 1024 / 1024).toFixed(1)
      const storagePct = STORAGE_TOTAL_GB > 0 ? +((usedGb / STORAGE_TOTAL_GB) * 100).toFixed(1) : 0

      return {
        failedPayments: {
          count: failedCount,
          recent: recentFailed.map((r) => ({
            id: r.id,
            amount: Number(r.amount), // paise
            reason: r.reason || 'Unknown',
            date: new Date(r.created_at).toISOString(),
          })),
        },
        // No request-error tracking infra yet. Surface email queue health
        // instead of fabricating numbers; the endpoint shape stays compatible.
        apiErrors: {
          count: Number(emailQ.dead || 0),
          recent: emailQ.dead > 0
            ? [{
              endpoint: 'email worker',
              status: 0,
              message: `${emailQ.dead} email(s) in dead-letter queue`,
              date: new Date().toISOString(),
            }]
            : [],
        },
        latency: {
          api: { avg: dbMs, p95: dbMs * 2, status: latencyStatus(dbMs) },
          db:  { avg: dbMs, p95: dbMs * 2, status: latencyStatus(dbMs) },
        },
        storage: {
          usedGb,
          totalGb: STORAGE_TOTAL_GB,
          percent: storagePct,
          status: storageStatus(storagePct),
        },
        // Static SLA target until real uptime tracking infra lands.
        // Documented in ADMIN_DASHBOARD_PLAN.md as a deferred item.
        uptime: {
          percent: 99.9,
          lastDowntime: null,
        },
        workers: workers.map((w) => {
          const expected = WORKER_INTERVALS_MS[w.name] || 60_000
          const ageMs = Date.now() - new Date(w.last_tick_at).getTime()
          const lagging = ageMs > expected * 2
          return {
            name: w.name,
            lastTickAt: new Date(w.last_tick_at).toISOString(),
            status: w.status === 'error' ? 'error' : lagging ? 'lagging' : 'ok',
            lastError: w.last_error || null,
          }
        }),
        queues: {
          emailPending: Number(emailQ.pending || 0),
          emailDead:    Number(emailQ.dead || 0),
          pendingWithdrawals: pendingWd,
        },
      }
    },
    { ttlMs: 30_000 },
  )
}

// ─── Q. Unified transactions (paginated, no cache) ─────────────────────────

const RAZORPAY_SOURCES = new Set(['platform_payment', 'agreement_credits', 'client_payment'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function transactionFailure(r) {
  if (r.status !== 'failed') return undefined
  if (r.source === 'withdrawal') {
    return describeStoredFailure(null, { kind: 'withdrawal', adminNote: r.failure_reason || null })
  }
  if (!RAZORPAY_SOURCES.has(r.source)) {
    return { category: 'unknown', title: 'Wallet entry failed', detail: 'The linked payment did not complete, so this wallet movement was cancelled.', nextStep: null }
  }
  return describeStoredFailure(r.failure_meta)
}

/**
 * Live, read-only list of every Razorpay payment attempt on the row's order,
 * with plain-language failure reasons. Only for Razorpay-backed sources.
 */
export async function getTransactionAttempts(id, source) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) return { error: 'Invalid transaction id', status: 400 }
  if (!RAZORPAY_SOURCES.has(source)) return { error: 'This transaction has no Razorpay payment attempts', status: 400 }

  const ref = await repo.getTransactionOrderRef(id, source)
  if (!ref) return { error: 'Transaction not found', status: 404 }
  if (!ref.razorpay_order_id) return { data: { orderId: null, attempts: [] } }

  let items
  try {
    // Lazy: keeps this analytics module loadable without Razorpay credentials.
    const razorpay = await import('../../payments/razorpay.service.js')
    items = await razorpay.fetchOrderPayments(ref.razorpay_order_id)
  } catch (err) {
    console.error('[Admin] Razorpay attempts lookup failed:', err.message)
    return { error: 'Could not reach Razorpay to load payment attempts', status: 502 }
  }

  const attempts = items
    .map(p => ({
      paymentId: p.id,
      status: p.status,
      amount: Number(p.amount ?? 0),
      currency: p.currency || 'INR',
      method: p.method || null,
      bank: p.bank || p.wallet || null,
      createdAt: p.created_at ? new Date(p.created_at * 1000).toISOString() : null,
      failure: p.status === 'failed'
        ? describeGatewayFailure({
            reason: p.error_reason, code: p.error_code, description: p.error_description,
            source: p.error_source, step: p.error_step, method: p.method, bank: p.bank || p.wallet,
          })
        : null,
    }))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))

  return { data: { orderId: ref.razorpay_order_id, attempts } }
}

export async function getEnhancedTransactions(params = {}) {
  const dateRange = params.from || params.to
    ? defaultRange(params.from, params.to)
    : {}
  const { rows, total } = await repo.listUnifiedTransactions({
    ...params,
    ...dateRange,
  })
  const data = rows.map((r) => ({
    id: r.id,
    photographerId: r.photographer_id,
    photographerName: r.photographer_name || 'Unknown',
    type: r.type,
    totalAmount: Number(r.total_amount ?? 0),
    platformFee: Number(r.platform_fee ?? 0),
    netAmount:   Number(r.net_amount ?? 0),
    source: r.source,
    referenceId: r.reference_id || null,
    razorpayOrderId: r.razorpay_order_id || null,
    razorpayPaymentId: r.razorpay_payment_id || null,
    status: r.status,
    failureReason: r.failure_reason || undefined,
    failure: transactionFailure(r),
    createdAt: new Date(r.created_at).toISOString(),
    settledAt: r.settled_at ? new Date(r.settled_at).toISOString() : undefined,
  }))
  return { data, total }
}
