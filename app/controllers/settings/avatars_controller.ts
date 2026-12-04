import { Hono } from 'hono'
import type { Environment } from '../../../config/worker_types'
import { first } from '../../models/application_record'

export const avatarRoutes = new Hono<Environment>()

avatarRoutes.get('/settings/avatar/:id', async (c) => {
  const db = c.env.DB
  const id = c.req.param('id')
  const file = await first<{ mime: string; contents: number[] }>(db, 'SELECT mime,contents FROM avatars WHERE user_id=?', id)
  c.header('Cache-Control', 'private, no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  if (file) {
    if (file.contents.length) return c.body(Uint8Array.from(file.contents), 200, { 'Content-Type': file.mime })
    const size = (await first<{ size: number }>(db, 'SELECT COALESCE(SUM(length(contents)),0) AS size FROM avatar_chunks WHERE user_id=?', id))?.size ?? 0
    const contents = new Uint8Array(size)
    let offset = 0
    for (let sequence = 0; offset < size; sequence++) {
      const chunk = await first<{ contents: number[] }>(db, 'SELECT contents FROM avatar_chunks WHERE user_id=? AND sequence=?', id, sequence)
      if (!chunk) return c.text('Profile image data is incomplete.', 500)
      contents.set(chunk.contents, offset)
      offset += chunk.contents.length
    }
    return c.body(contents, 200, { 'Content-Type': file.mime })
  }
  const user = await first<{ name: string; email: string; first_name: string | null; last_name: string | null }>(db,
    'SELECT name,email,first_name,last_name FROM users WHERE id=?', id)
  if (!user) return c.notFound()
  const letters = (user.first_name && user.last_name
    ? Array.from(user.first_name)[0] + Array.from(user.last_name)[0]
    : Array.from(user.first_name ?? user.name ?? user.email)[0] ?? 'U').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '')
  return c.body(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" fill="#e5edfb"/><text x="48" y="59" text-anchor="middle" font-size="29" fill="#264985" font-family="sans-serif">${letters}</text></svg>`, 200, {
    'Content-Type': 'image/svg+xml; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; sandbox",
  })
})
