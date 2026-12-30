import {
  AUTOREPLY_DEFAULT_SESSION,
  AUTOREPLY_REPLY_DELAY_MAX_MS,
  AUTOREPLY_REPLY_DELAY_MIN_MS,
  AUTOREPLY_WA_API_BASE,
  AUTOREPLY_WA_API_TOKEN,
} from './autoreply-env.js'
import { isVisionInboundType } from './autoreply-vision.js'

export type WaMessageRecord = {
  id: string
  chat_jid: string
  from_me: number | boolean
  participant_jid?: string | null
  sender_jid?: string | null
  body?: string | null
  transcript?: string | null
  type?: string | null
  ts: number
  // Path of the downloaded file, relative to the repo. Set once the download is done.
  media_path?: string | null
}

type MessagesResponse = {
  session: string
  jid: string
  messages: WaMessageRecord[]
}

type SendResponse = {
  ok: boolean
  id: string
  jid: string
  ts: number
}

type ResolvedContact = {
  matched?: boolean
  display_name?: string | null
  phone?: string | null
}

function authHeaders(): HeadersInit {
  if (!AUTOREPLY_WA_API_TOKEN) {
    throw new Error('[autoreply/wa] AUTOREPLY_WA_API_TOKEN or API_TOKEN is required')
  }
  return { Authorization: `Bearer ${AUTOREPLY_WA_API_TOKEN}` }
}

export async function fetchRecentMessages(jid: string, session = AUTOREPLY_DEFAULT_SESSION, limit = 15): Promise<WaMessageRecord[]> {
  const url = new URL(`${AUTOREPLY_WA_API_BASE}/messages`)
  url.searchParams.set('session', session)
  url.searchParams.set('jid', jid)
  url.searchParams.set('limit', String(limit))

  const res = await fetch(url, { headers: authHeaders() })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`[autoreply/wa] failed to fetch messages (${res.status}): ${text}`)
  }
  const payload = await res.json() as MessagesResponse
  return payload.messages ?? []
}

export async function resolvePreferredChatLabel(
  jid: string | null | undefined,
  session = AUTOREPLY_DEFAULT_SESSION,
): Promise<string | null> {
  if (!jid) return null
  const url = new URL(`${AUTOREPLY_WA_API_BASE}/contacts/resolve`)
  url.searchParams.set('session', session)
  url.searchParams.set('q', jid)

  const res = await fetch(url, { headers: authHeaders() })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(`[autoreply/wa] failed to resolve contact (${res.status}): ${text}`)
  }
  const payload = await res.json() as ResolvedContact
  return payload.display_name?.trim() || payload.phone?.trim() || null
}

export async function sendTextReply(params: {
  to: string
  text: string
  session?: string
  quoted_id?: string | null
}): Promise<SendResponse> {
  const res = await fetch(`${AUTOREPLY_WA_API_BASE}/send`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders(),
    },
    body: JSON.stringify({
      session: params.session ?? AUTOREPLY_DEFAULT_SESSION,
      to: params.to,
      text: params.text,
      quoted_id: params.quoted_id ?? undefined,
      sent_by: 'agent',
    }),
  })

  if (!res.ok) {
    const text = await res.text()
    throw new Error(`[autoreply/wa] failed to send text (${res.status}): ${text}`)
  }
  return await res.json() as SendResponse
}

export async function waitForInboundMessageContext(params: {
  jid: string
  messageId: string
  session?: string
  desiredType?: string | null
  attempts?: number
  delayMs?: number
}): Promise<WaMessageRecord | null> {
  const { jid, messageId, session = AUTOREPLY_DEFAULT_SESSION, desiredType } = params
  const isAudio = desiredType === 'audio'
  // The row of a picture exists before its file is downloaded, so poll a little longer.
  const isVisual = isVisionInboundType(desiredType)
  const attempts = params.attempts ?? (isAudio ? 6 : isVisual ? 4 : 3)
  const delayMs = params.delayMs ?? (isAudio ? 2000 : isVisual ? 1500 : 700)

  let withoutFile: WaMessageRecord | null = null
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const messages = await fetchRecentMessages(jid, session, 20)
    const match = messages.find((message) => message.id === messageId)
    if (match) {
      const text = (match.transcript || match.body || '').trim()
      if (isVisual && !match.media_path) withoutFile = match
      else if (!isAudio || text) return match
    }
    if (attempt < attempts - 1) {
      await sleep(delayMs)
    }
  }

  // Without the file the caption is still useful; the media just stays unseen.
  return withoutFile
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const DELAY_CHARS_PER_SECOND = 5
const LONG_PAUSE_CHANCE = 0.25

/** Random wait before an auto-send. Grows with the length of both messages and stays inside the configured window. */
export function humanReplyDelayMs(
  incomingLength: number,
  replyLength: number,
  minMs = AUTOREPLY_REPLY_DELAY_MIN_MS,
  maxMs = AUTOREPLY_REPLY_DELAY_MAX_MS,
): number {
  const max = Math.max(minMs, maxMs)
  const reading = ((Math.max(0, incomingLength) + Math.max(0, replyLength)) / DELAY_CHARS_PER_SECOND) * 1000
  const jittered = (minMs + reading) * (0.6 + Math.random() * 0.9)
  const pause = Math.random() < LONG_PAUSE_CHANCE ? 45_000 + Math.random() * 120_000 : 0
  return Math.round(Math.max(minMs, Math.min(jittered + pause, max)))
}

/** True when anybody wrote in this chat after `afterTs`: the other person again, or the operator. */
export async function hasNewerMessage(params: { jid: string; afterTs: number; session?: string }): Promise<boolean> {
  const messages = await fetchRecentMessages(params.jid, params.session, 12)
  return messages.some((message) => message.ts > params.afterTs)
}
