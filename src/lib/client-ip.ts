// ============================================================
// The caller's IP, for rate-limit keys on public routes.
//
// X-Forwarded-For is a list the CALLER starts: anyone can send
// "X-Forwarded-For: 1.2.3.4" and every proxy on the way appends the
// address it saw. Only the entries added by our own proxies can be
// trusted, and those are at the RIGHT end. Production runs behind
// Traefik (Dokploy), which appends the real client address, so the
// default takes the last entry (TRUSTED_PROXY_HOPS = 1). With another
// proxy in front of Traefik (a load balancer), set TRUSTED_PROXY_HOPS=2.
//
// Behind Cloudflare the rightmost entry is a Cloudflare edge address,
// shared by thousands of visitors; set TRUST_CLOUDFLARE=true to use
// `cf-connecting-ip` instead. Only do that when the origin is reachable
// exclusively through Cloudflare, or the header can be forged.
//
// Fallbacks: `x-real-ip` (Traefik sets it to the address it saw), then
// 'unknown' (local dev), which makes the limit global — fine there.
// ============================================================

export interface ClientIpEnv {
  TRUST_CLOUDFLARE?: string
  TRUSTED_PROXY_HOPS?: string
}

const DEFAULT_HOPS = 1
const MAX_HOPS = 10

function trustedHops(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return DEFAULT_HOPS
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 0) return DEFAULT_HOPS
  return Math.min(n, MAX_HOPS)
}

function isTrue(raw: string | undefined): boolean {
  return raw !== undefined && ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase())
}

/** Strips an IPv4 port ("1.2.3.4:5678") and IPv6 brackets ("[::1]:80"). */
function cleanIp(value: string): string {
  const v = value.trim()
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(v)
  if (bracketed) return bracketed[1]
  const v4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(v)
  if (v4WithPort) return v4WithPort[1]
  return v
}

/**
 * Best-effort client IP. See the header for the trust model.
 * `env` is injectable for tests; production reads process.env.
 */
export function clientIp(
  request: Request,
  env: ClientIpEnv = process.env as ClientIpEnv,
): string {
  const headers = request.headers

  if (isTrue(env.TRUST_CLOUDFLARE)) {
    const cf = headers.get('cf-connecting-ip')?.trim()
    if (cf) return cleanIp(cf)
  }

  const hops = trustedHops(env.TRUSTED_PROXY_HOPS)
  const xff = headers.get('x-forwarded-for')
  if (xff && hops > 0) {
    const entries = xff
      .split(',')
      .map((e) => e.trim())
      .filter(Boolean)
    if (entries.length > 0) {
      // Fewer entries than trusted hops: the request skipped a proxy we
      // expected, so the leftmost is the closest thing to the client.
      const index = Math.max(0, entries.length - hops)
      return cleanIp(entries[index])
    }
  }

  const realIp = headers.get('x-real-ip')?.trim()
  if (realIp) return cleanIp(realIp)
  return 'unknown'
}
