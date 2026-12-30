import { buildAlbumGalleryUrl, buildClientGalleryUrl } from '../../utils/gallery-url.js'
import { readStoredAccessCode } from '../../utils/accessCode.js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isValidAlbumId(albumId) {
  return typeof albumId === 'string' && UUID_PATTERN.test(albumId)
}

export function formatAlbumFollowupDetails(row) {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    totalPhotos: Number(row.image_count ?? 0),
    selectedPhotos: Number(row.selected_count ?? 0),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    isExpired: Boolean(row.is_expired),
    isDeleted: Boolean(row.is_deleted),
    selectionStatus: row.selection_status ?? (row.status === 'completed' ? 'submitted' : null),
    selectionSubmittedAt: row.selection_submitted_at ?? null,
    customer: {
      name: row.customer_name ?? null,
      phone: row.customer_phone ?? null,
      email: row.customer_email ?? null,
    },
    photographer: {
      businessName: row.photographer_business_name ?? null,
      registeredName: row.photographer_registered_name ?? null,
      phone: row.photographer_phone ?? null,
      email: row.photographer_email ?? null,
    },
    gallery: {
      url: row.client_share_id
        ? buildClientGalleryUrl(row.client_share_id)
        : buildAlbumGalleryUrl(row.share_id),
      accessCode: readStoredAccessCode(row.access_code),
      passwordSet: Boolean(row.has_password),
    },
  }
}
