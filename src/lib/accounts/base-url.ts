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

// Re-exported for the callers that import it from here; the trust model
// (rightmost X-Forwarded-For hop, TRUST_CLOUDFLARE) lives in client-ip.ts.
export { clientIp } from '@/lib/client-ip'
