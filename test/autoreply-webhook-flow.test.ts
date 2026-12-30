// End to end through the sidecar: webhook in, fake Claude CLI, fake bridge API out.
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const dir = mkdtempSync(join(tmpdir(), 'wa-flow-test-'))
const DELAY_MS = 600
const REPLY = 'going well, the garden is nearly done'

type Row = { id: string; chat_jid: string; direction: string; type: string; body: string | null; ts: number; media_path?: string | null }
let rows: Row[] = []
let sent: Array<{ to: string; text: string }> = []

const bridge = createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', () => {
    const url = new URL(req.url ?? '/', 'http://bridge')
    res.setHeader('Content-Type', 'application/json')
    if (url.pathname === '/v1/messages') {
      const jid = url.searchParams.get('jid')
      res.end(JSON.stringify({ messages: rows.filter((r) => r.chat_jid === jid).sort((a, b) => b.ts - a.ts) }))
    } else if (url.pathname === '/v1/send') {
      const { to, text } = JSON.parse(body) as { to: string; text: string }
      sent = [...sent, { to, text }]
      res.end(JSON.stringify({ ok: true, id: `main:OUT${sent.length}`, jid: to, ts: Date.now() }))
    } else {
      res.end('{}')
    }
  })
})
const listen = (server: Server) => new Promise<number>((done) => {
  server.listen(0, '127.0.0.1', () => done((server.address() as AddressInfo).port))
})
const bridgePort = await listen(bridge)
const probe = createServer()
const sidecarPort = await listen(probe)
await new Promise((done) => probe.close(done))

const fakeCli = join(dir, 'claude')
writeFileSync(fakeCli, `#!/usr/bin/env node
require('node:fs').readFileSync(0)
console.log(JSON.stringify({ reply: ${JSON.stringify(REPLY)}, confidence: 0.95, should_send: true, needs_review: false, reasons: [] }))
`)
chmodSync(fakeCli, 0o755)

Object.assign(process.env, {
  API_TOKEN: 'test-token-'.padEnd(40, '0'),
  WA_TZ: 'UTC',
  WA_DB_PATH: join(dir, 'wa.db'),
  AUTOREPLY_DATA_DIR: join(dir, 'autoreply'),
  AUTOREPLY_STYLE_CORPUS_PATH: join(dir, 'corpus.md'),
  AUTOREPLY_TOKEN: 'sidecar-token',
  AUTOREPLY_HOST: '127.0.0.1',
  AUTOREPLY_PORT: String(sidecarPort),
  AUTOREPLY_WA_API_BASE: `http://127.0.0.1:${bridgePort}/v1`,
  AUTOREPLY_WA_API_TOKEN: 'bridge-token',
  AUTOREPLY_CLAUDE_BIN: fakeCli,
  AUTOREPLY_LLM_PROVIDER: 'claude-cli',
  AUTOREPLY_LLM_MODEL: '',
  AUTOREPLY_DEFAULT_SESSION: 'main',
  AUTOREPLY_REPLY_DELAY_MIN_MS: String(DELAY_MS),
  AUTOREPLY_REPLY_DELAY_MAX_MS: String(DELAY_MS),
  SUPABASE_URL: '',
  SUPABASE_SERVICE_ROLE_KEY: '',
  AUTOREPLY_VISION: '',
  AUTOREPLY_NOTIFY_CHANNEL: '',
  AUTOREPLY_NOTIFY_WEBHOOK_URL: '',
  AUTOREPLY_TELEGRAM_BOT_TOKEN: '',
  AUTOREPLY_SLACK_WEBHOOK_URL: '',
  AUTOREPLY_SLACK_BOT_TOKEN: '',
  AUTOREPLY_NOTIFY_WA_TO: '',
})

const store = await import('../src/autoreply-store.js')
const { startAutoReplyServer } = await import('../src/autoreply-server.js')
await startAutoReplyServer()

const setMode = (mode: 'auto' | 'off') => store.writePolicy({ ...store.getDefaultPolicy(), mode, scope: 'all' })

let counter = 0
/** A new chat with one inbound message, in which the operator has written before. */
function newChat(over: Partial<Row> = {}): Row {
  counter += 1
  const chat = `1202555010${counter}@s.whatsapp.net`
  const row = { id: `main:IN${counter}`, chat_jid: chat, direction: 'in', type: 'text', body: 'how is the garden coming along?', ts: Date.now(), ...over }
  rows = [...rows, row]
  store.recordOperatorReplies([{ message_id: `main:OLD${counter}`, session: 'main', chat_jid: chat, body: 'yeah it is fine', ts: row.ts - 60_000 }])
  return row
}

async function deliver(row: Row): Promise<{ body: Record<string, unknown>; ms: number }> {
  const start = Date.now()
  const res = await fetch(`http://127.0.0.1:${sidecarPort}/webhook`, {
    method: 'POST',
    headers: { Authorization: 'Bearer sidecar-token', 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: 'message', session: 'main', message: { ...row, from_jid: row.chat_jid } }),
  })
  return { body: await res.json() as Record<string, unknown>, ms: Date.now() - start }
}

type Audit = { event: string; data: Record<string, unknown> }
const audits = (id: string): Audit[] => readFileSync(join(dir, 'autoreply', 'audit.ndjson'), 'utf8').trim().split('\n')
  .map((line) => JSON.parse(line) as Audit)
  .filter(({ data }) => data.message_id === id || data.inbound_message_id === id)

async function waitForAudit(id: string, event: string): Promise<Audit['data']> {
  for (let i = 0; i < 200; i += 1) {
    const found = audits(id).find((entry) => entry.event === event)
    if (found) return found.data
    await new Promise((done) => setTimeout(done, 50))
  }
  throw new Error(`no ${event} for ${id}: ${JSON.stringify(audits(id))}`)
}

test.after(() => {
  bridge.close()
  rmSync(dir, { recursive: true, force: true })
  // The sidecar has no stop function; end the process once the results are out.
  setTimeout(() => process.exit(), 100).unref()
})

test('acknowledges at once, drops the retry, and sends one reply after the delay', async () => {
  setMode('auto')
  const row = newChat()
  const first = await deliver(row)
  const retry = await deliver(row)
  assert.deepEqual(first.body, { ok: true, accepted: true })
  assert.deepEqual(retry.body, { ok: true, skipped: 'already_processing' })
  await waitForAudit(row.id, 'auto_send_delay')
  assert.equal(sent.length, 0, 'nothing goes out before the delay is over')
  await waitForAudit(row.id, 'auto_sent')
  assert.deepEqual(sent, [{ to: row.chat_jid, text: REPLY }])
})

test('switching auto mode off stops a reply that is already waiting', async () => {
  setMode('auto')
  sent = []
  const row = newChat()
  await deliver(row)
  await waitForAudit(row.id, 'auto_send_delay')
  setMode('off')
  const dropped = await waitForAudit(row.id, 'auto_send_dropped')
  assert.deepEqual(dropped.reasons, ['auto mode is no longer active for this chat'])
  assert.deepEqual(sent, [])
})

test('a newer message in the chat, also from the operator, drops the waiting reply', async () => {
  setMode('auto')
  for (const direction of ['in', 'out']) {
    sent = []
    const row = newChat()
    await deliver(row)
    await waitForAudit(row.id, 'auto_send_delay')
    rows = [...rows, { ...row, id: `${row.id}-newer`, direction, ts: row.ts + 1000 }]
    const dropped = await waitForAudit(row.id, 'auto_send_dropped')
    assert.deepEqual(dropped.reasons, ['newer message in this chat'], direction)
    assert.deepEqual(sent, [])
  }
})

test('a captioned picture nobody described is never answered automatically', async () => {
  setMode('auto')
  sent = []
  const row = newChat({ type: 'image', body: 'what do you think of this?', media_path: './data/media/none.jpg' })
  await deliver(row)
  const blocked = await waitForAudit(row.id, 'safety_blocked')
  assert.ok((blocked.reasons as string[]).includes('inbound is non-text media the agent cannot see'))
  assert.deepEqual(sent, [])
})
