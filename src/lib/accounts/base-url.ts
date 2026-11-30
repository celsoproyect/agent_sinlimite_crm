// The public URL of this deployment, for links we hand to people (the
// new client's login link, Supabase's email confirmation redirect).
// The configured URL wins; behind Dokploy's proxy the request's own
// origin can be the container's internal address.

import { appBaseUrl } from '@/lib/google-calendar/oauth'

export function publicBaseUrl(request: Request): string {
  const configured = appBaseUrl()
  if (configured) return configured
  const host = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim()
  if (host) {
    const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https'
    return `${proto}://${host}`
  }
  return new URL(request.url).origin
}

export function clientIp(request: Request): string {
  const xff = request.headers.get('x-forwarded-for')
  if (xff) return xff.split(',')[0].trim()
  return request.headers.get('x-real-ip')?.trim() || 'unknown'
}
