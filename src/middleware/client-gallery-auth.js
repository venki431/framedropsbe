import jwt from 'jsonwebtoken'
import * as clientAuthService from '../services/client-auth.service.js'
import * as albumRepo from '../repositories/album.repository.js'
import * as clientRepo from '../repositories/client.repository.js'
import * as R from '../utils/response.js'

const JWT_ISSUER = process.env.JWT_ISSUER || 'framedrops'
const CLIENT_AUDIENCE = 'framedrops-gallery'

function readClientToken(req) {
  const header = req.headers.authorization || ''
  return header.startsWith('Bearer ') ? header.slice(7) : null
}

export function createClientGalleryAuthMiddleware({
  allowFolderAlbums = false,
  validateSession = clientAuthService.validateSession,
  findClientByShareId = clientRepo.findByShareId,
  findAlbumByShareId = albumRepo.findByShareId,
} = {}) {
  return async function requireClientGalleryAuth(req, res, next) {
    const token = readClientToken(req)
    if (!token) return R.error(res, 'Gallery access code required', 401)

    let payload
    try {
      payload = jwt.verify(token, process.env.JWT_SECRET, {
        algorithms: ['HS256'],
        issuer: JWT_ISSUER,
        audience: CLIENT_AUDIENCE,
      })
    } catch {
      return R.error(res, 'Gallery session is invalid or expired', 401)
    }

    if (
      typeof payload !== 'object' ||
      payload.role !== 'client' ||
      typeof payload.sub !== 'string' ||
      typeof payload.shareId !== 'string' ||
      typeof req.params.shareId !== 'string'
    ) {
      return R.error(res, 'Gallery session is invalid or expired', 401)
    }

    try {
      const sessionResult = await validateSession(payload.sub)
      const session = sessionResult?.data
      if (!session || session.id !== payload.sub || session.share_id !== payload.shareId) {
        return R.error(res, 'Gallery session is invalid or expired', 401)
      }

      let allowed = payload.shareId === req.params.shareId
      if (!allowed && allowFolderAlbums) {
        const folder = await findClientByShareId(payload.shareId)
        if (folder) {
          const album = await findAlbumByShareId(req.params.shareId)
          allowed = Boolean(album && album.client_id === folder.id)
        }
      }
      if (!allowed) return R.error(res, 'Gallery session is invalid or expired', 401)

      req.clientSession = { id: session.id, shareId: session.share_id }
      return next()
    } catch (err) {
      return next(err)
    }
  }
}

export const requireClientGalleryAuth = createClientGalleryAuthMiddleware()
export const requireClientGalleryOrFolderAuth = createClientGalleryAuthMiddleware({
  allowFolderAlbums: true,
})
