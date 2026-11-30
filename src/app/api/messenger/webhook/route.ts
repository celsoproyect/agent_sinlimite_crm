import { NextResponse, after } from 'next/server'
import { verifyMetaWebhookSignature } from '@/lib/whatsapp/webhook-signature'
import { safeEqual } from '@/lib/security/safe-compare'
import { processMessengerWebhook } from '@/lib/messenger/inbound'
import type { MessengerWebhookBody } from '@/lib/messenger/webhook'
import { logMetaError } from '@/lib/meta/log'

// Messenger webhooks (module `messenger`, migration 085). Configured in
// the Meta app under Messenger → Settings → Webhooks (object "page"):
// callback <base>/api/messenger/webhook, verify token
// META_WEBHOOK_VERIFY_TOKEN, fields messages, messaging_postbacks,
// message_echoes, message_reads, messaging_referrals.
export const maxDuration = 60

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url)
  const expected = process.env.META_WEBHOOK_VERIFY_TOKEN
  if (
    searchParams.get('hub.mode') === 'subscribe' &&
    expected &&
    safeEqual(searchParams.get('hub.verify_token'), expected) &&
    searchParams.get('hub.challenge')
  ) {
    return new Response(searchParams.get('hub.challenge'), { status: 200, headers: { 'Content-Type': 'text/plain' } })
  }
  return NextResponse.json({ error: 'Verification failed' }, { status: 403 })
}

export async function POST(request: Request) {
  // Raw bytes: the signature covers exactly what Meta sent.
  const rawBody = await request.text()
  const secret = process.env.META_APP_SECRET
  if (!secret || !verifyMetaWebhookSignature(rawBody, request.headers.get('x-hub-signature-256'), secret)) {
    console.warn('[messenger] rejected webhook with an invalid signature')
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 })
  }

  let body: MessengerWebhookBody
  try {
    body = JSON.parse(rawBody)
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  // Ack fast (Meta retries slow acks) and keep working in after().
  after(async () => {
    try {
      await processMessengerWebhook(body)
    } catch (err) {
      logMetaError('messenger', 'processing the webhook failed', err)
    }
  })
  return NextResponse.json({ status: 'received' })
}
