import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const dir = mkdtempSync(join(tmpdir(), 'wa-transcribe-test-'))
// Set both, otherwise env.ts would write generated values to the repo's .env.
process.env.API_TOKEN = 'test-token-'.padEnd(40, '0')
process.env.WA_TZ = 'UTC'
const localPython = join(dir, 'fake-python')
const setLocal = (script: string) => {
  writeFileSync(localPython, `#!/bin/sh\n${script}\n`)
  chmodSync(localPython, 0o755)
}
setLocal('echo "local text"')
process.env.ELEVENLABS_API_KEY = 'test-elevenlabs'
process.env.OPENAI_API_KEY = 'test-openai'
process.env.TRANSCRIBE_LOCAL_PYTHON = localPython

const audio = join(dir, 'main:MESSAGE-ID.ogg')
writeFileSync(audio, 'not really audio')

const { transcribeAudio, TranscribeError } = await import('../src/transcribe.js')

type Call = { host: string; form: FormData }
const realFetch = globalThis.fetch

function mockFetch(status: Record<string, number>): Call[] {
  const calls: Call[] = []
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const { host } = new URL(String(url))
    calls.push({ host, form: init?.body as FormData })
    return new Response(JSON.stringify({ text: ` ${host} text ` }), { status: status[host] ?? 200 })
  }) as typeof fetch
  return calls
}

test.after(() => {
  globalThis.fetch = realFetch
  rmSync(dir, { recursive: true, force: true })
})

test('uses ElevenLabs first and never sends the message id as file name', async () => {
  const calls = mockFetch({})
  assert.equal(await transcribeAudio(audio), 'api.elevenlabs.io text')
  assert.deepEqual(calls.map((c) => c.host), ['api.elevenlabs.io'])
  assert.equal((calls[0].form.get('file') as File).name, 'audio.ogg')
})

test('falls back to local transcription when ElevenLabs fails', async () => {
  const calls = mockFetch({ 'api.elevenlabs.io': 500 })
  assert.equal(await transcribeAudio(audio), 'local text')
  assert.equal(calls.length, 1)
})

test('falls back to OpenAI last and reports every failure', async () => {
  setLocal('echo "no model" >&2; exit 1')
  const calls = mockFetch({ 'api.elevenlabs.io': 500 })
  assert.equal(await transcribeAudio(audio), 'api.openai.com text')
  assert.deepEqual(calls.map((c) => c.host), ['api.elevenlabs.io', 'api.openai.com'])

  mockFetch({ 'api.elevenlabs.io': 500, 'api.openai.com': 429 })
  await assert.rejects(transcribeAudio(audio), (error: Error) => {
    assert.ok(error instanceof TranscribeError)
    assert.match(error.message, /elevenlabs: ElevenLabs 500.*local: .*no model.*openai: OpenAI 429/s)
    return true
  })
})
