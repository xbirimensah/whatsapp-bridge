import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { dirname, extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { ELEVENLABS_API_KEY, OPENAI_API_KEY, TRANSCRIBE_LOCAL_MODEL, TRANSCRIBE_LOCAL_PYTHON } from './env.js'

const execFileAsync = promisify(execFile)
const LOCAL_SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'transcribe_local.py')
const LOCAL_TIMEOUT_MS = 5 * 60 * 1000
// launchd starts us without Homebrew on PATH; mlx-whisper shells out to ffmpeg.
const LOCAL_PATH = ['/opt/homebrew/bin', '/usr/local/bin', process.env.PATH ?? '/usr/bin:/bin'].join(':')

const SCRIBE_ENDPOINT = 'https://api.elevenlabs.io/v1/speech-to-text'
const SCRIBE_MODEL = 'scribe_v2'
const SCRIBE_TIMEOUT_MS = 2 * 60 * 1000

const ENDPOINT = 'https://api.openai.com/v1/audio/transcriptions'
const MODEL = 'whisper-1'
const MAX_BYTES = 25 * 1024 * 1024 // OpenAI rejects > 25 MB anyway

export class TranscribeError extends Error {}

async function transcribeLocal(filePath: string): Promise<string> {
  if (!TRANSCRIBE_LOCAL_PYTHON) throw new TranscribeError('TRANSCRIBE_LOCAL_PYTHON not set')
  const args = [LOCAL_SCRIPT, filePath, TRANSCRIBE_LOCAL_MODEL ?? '']
  try {
    const { stdout } = await execFileAsync(TRANSCRIBE_LOCAL_PYTHON, args, {
      timeout: LOCAL_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, PATH: LOCAL_PATH },
    })
    return stdout.trim()
  } catch (err) {
    const e = err as Error & { stderr?: string }
    throw new TranscribeError(`local: ${(e.stderr || e.message).slice(-300)}`)
  }
}

async function transcribeScribe(
  filePath: string,
  opts: { mime?: string | null; language?: string } = {},
): Promise<string> {
  if (!ELEVENLABS_API_KEY) throw new TranscribeError('ELEVENLABS_API_KEY not set')
  const buf = await readFile(filePath)
  const mime = opts.mime ?? 'audio/ogg'
  // Generic filename: the original carries `<session>:<msg_id>`.
  const ext = extname(filePath).slice(1) || 'ogg'
  const form = new FormData()
  form.append('file', new Blob([buf], { type: mime }), `audio.${ext}`)
  form.append('model_id', SCRIBE_MODEL)
  form.append('tag_audio_events', 'false')
  if (opts.language) form.append('language_code', opts.language)
  const res = await fetch(SCRIBE_ENDPOINT, {
    method: 'POST',
    headers: { 'xi-api-key': ELEVENLABS_API_KEY },
    body: form,
    signal: AbortSignal.timeout(SCRIBE_TIMEOUT_MS),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new TranscribeError(`ElevenLabs ${res.status}: ${detail.slice(0, 300)}`)
  }
  const json = (await res.json()) as { text?: string }
  return (json.text ?? '').trim()
}

/** Tries every configured backend in order: ElevenLabs Scribe, local mlx-whisper, OpenAI whisper-1. */
export async function transcribeAudio(
  filePath: string,
  opts: { mime?: string | null; language?: string } = {},
): Promise<string> {
  const attempts: Array<[string, () => Promise<string>]> = []
  if (ELEVENLABS_API_KEY) attempts.push(['elevenlabs', () => transcribeScribe(filePath, opts)])
  if (TRANSCRIBE_LOCAL_PYTHON) attempts.push(['local', () => transcribeLocal(filePath)])
  if (OPENAI_API_KEY) attempts.push(['openai', () => transcribeOpenAI(filePath, opts)])
  if (attempts.length === 0) throw new TranscribeError('no transcription backend configured')
  const errors: string[] = []
  for (const [name, run] of attempts) {
    try {
      return await run()
    } catch (err) {
      errors.push(`${name}: ${(err as Error).message}`)
    }
  }
  throw new TranscribeError(errors.join(' | ').slice(0, 900))
}

async function transcribeOpenAI(
  filePath: string,
  opts: { mime?: string | null; language?: string } = {},
): Promise<string> {
  if (!OPENAI_API_KEY) throw new TranscribeError('OPENAI_API_KEY not set')

  const info = await stat(filePath)
  if (info.size > MAX_BYTES) throw new TranscribeError(`audio too large (${info.size} bytes)`)

  const buf = await readFile(filePath)
  // WhatsApp PTT is OPUS in OGG; standard audio can be m4a/aac.
  const mime = opts.mime ?? 'audio/ogg'
  // Use a generic filename — the original carries `<session>:<msg_id>` which we
  // don't want to send to a third party.
  const ext = extname(filePath).slice(1) || 'ogg'
  const filename = `audio.${ext}`

  const form = new FormData()
  form.append('file', new Blob([buf], { type: mime }), filename)
  form.append('model', MODEL)
  if (opts.language) form.append('language', opts.language)
  form.append('response_format', 'json')

  const res = await fetch(ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
    body: form,
  })

  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new TranscribeError(`OpenAI ${res.status}: ${detail.slice(0, 300)}`)
  }
  const json = (await res.json()) as { text?: string }
  const text = (json.text ?? '').trim()
  return text
}
