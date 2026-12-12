import { CLIENT_MAX_IMAGES, MAX_PHOTOS_PER_ALBUM } from '../config/pricing.js'

export function assertPhotoUploadCapacity({ albumCount, clientCount, clientId, addCount }) {
  if (!Number.isSafeInteger(addCount) || addCount <= 0) {
    const error = new Error('Upload count must be a positive integer')
    error.status = 400
    throw error
  }

  if (clientId && clientCount + addCount > CLIENT_MAX_IMAGES) {
    const error = new Error(
      `Client image limit reached (${CLIENT_MAX_IMAGES}). Delete some photos to upload more.`
    )
    error.status = 403
    error.code = 'CLIENT_LIMIT_REACHED'
    throw error
  }

  if (albumCount + addCount > MAX_PHOTOS_PER_ALBUM) {
    const error = new Error(
      `Album limit reached (max ${MAX_PHOTOS_PER_ALBUM} images per album). Use auto-split for larger uploads.`
    )
    error.status = 400
    error.code = 'ALBUM_LIMIT_REACHED'
    throw error
  }
}
