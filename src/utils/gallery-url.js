const APP_BASE_URL = process.env.APP_BASE_URL ||
  process.env.ALLOWED_ORIGINS?.split(',')[0]?.trim() ||
  'http://localhost:5173'

export function buildAlbumGalleryUrl(shareId) {
  return shareId ? `${APP_BASE_URL}/gallery/${encodeURIComponent(shareId)}` : null
}

export function buildClientGalleryUrl(shareId) {
  return shareId ? `${APP_BASE_URL}/gallery/client/${encodeURIComponent(shareId)}` : null
}
