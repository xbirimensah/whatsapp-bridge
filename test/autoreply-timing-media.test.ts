import assert from 'node:assert/strict'
import test from 'node:test'

import { evaluateAutoSendSafety } from '../src/autoreply-safety.js'
import { humanReplyDelayMs } from '../src/autoreply-wa.js'
import { AUTOREPLY_REPLY_DELAY_MAX_MS, AUTOREPLY_REPLY_DELAY_MIN_MS } from '../src/autoreply-env.js'

const baseDraft = {
  reply: 'Let me check the details and come back to you',
  confidence: 0.9,
  should_send: true,
  needs_review: false,
  reasons: [] as string[],
}

function hasMediaReason(inboundType: string | null, mediaDescribed = false): boolean {
  return evaluateAutoSendSafety({
    chatJid: '12025550104@s.whatsapp.net',
    messageId: `media-test-${inboundType ?? 'none'}`,
    incomingText: 'ok',
    draft: baseDraft,
    isGroup: false,
    recentGeneratedReplies: [],
    inboundType,
    mediaDescribed,
  }).reasons.includes('inbound is non-text media the agent cannot see')
}

test('blocks auto-send for sticker, image and video the agent cannot see', () => {
  assert.equal(hasMediaReason('sticker'), true)
  assert.equal(hasMediaReason('image'), true)
  assert.equal(hasMediaReason('video'), true)
  assert.equal(hasMediaReason('ptv'), true)
})

test('allows auto-send for visual media once a vision description exists', () => {
  assert.equal(hasMediaReason('sticker', true), false)
  assert.equal(hasMediaReason('image', true), false)
  assert.equal(hasMediaReason('video', true), false)
  assert.equal(hasMediaReason('ptv', true), false)
})

test('does not block text or transcribed audio inbound', () => {
  assert.equal(hasMediaReason('text'), false)
  assert.equal(hasMediaReason('audio'), false)
  assert.equal(hasMediaReason(null), false)
})

test('human reply delay is randomized, length-scaled and clamped to the window', () => {
  for (let i = 0; i < 300; i += 1) {
    const d = humanReplyDelayMs(20, 20)
    assert.ok(d >= AUTOREPLY_REPLY_DELAY_MIN_MS && d <= AUTOREPLY_REPLY_DELAY_MAX_MS, `delay ${d}ms out of window`)
  }
  const avg = (inc: number, rep: number) =>
    Array.from({ length: 800 }, () => humanReplyDelayMs(inc, rep)).reduce((a, b) => a + b, 0) / 800
  assert.ok(avg(260, 200) > avg(15, 15), 'longer messages should wait longer on average')
})
