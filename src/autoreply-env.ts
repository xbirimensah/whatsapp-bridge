import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const ENV_PATH = '.env'

// Exposed so the model layer can re-read newly-added provider keys from .env
// without a full process restart (env is only loaded into process.env at boot).
export const ENV_FILE_PATH = ENV_PATH

export function readEnvFile(path: string): Record<string, string> {
  if (!existsSync(path)) return {}
  const out: Record<string, string> = {}
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq < 1) continue
    const key = trimmed.slice(0, eq).trim()
    let value = trimmed.slice(eq + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

function loadDotEnv(): void {
  for (const [key, value] of Object.entries(readEnvFile(ENV_PATH))) {
    if (!(key in process.env)) process.env[key] = value
  }
}

loadDotEnv()
// .env holds bearer tokens + provider keys — keep it unreadable to other local users.
if (existsSync(ENV_PATH)) {
  try {
    chmodSync(ENV_PATH, 0o600)
  } catch {}
}

function required(key: string): string {
  const value = process.env[key]?.trim()
  if (!value) throw new Error(`[autoreply/env] ${key} is required but not set`)
  return value
}

// An empty or invalid value means the default, never "no delay".
function durationMs(key: string, fallback: number): number {
  const raw = process.env[key]?.trim()
  const value = Number(raw)
  return raw && Number.isFinite(value) && value >= 0 ? value : fallback
}

export const AUTOREPLY_TOKEN = process.env.AUTOREPLY_TOKEN?.trim() || null
export const AUTOREPLY_PORT = Number(process.env.AUTOREPLY_PORT ?? 8081)
export const AUTOREPLY_HOST = process.env.AUTOREPLY_HOST ?? '127.0.0.1'
export const AUTOREPLY_DATA_DIR = process.env.AUTOREPLY_DATA_DIR?.trim() || './data/autoreply'

export const WHATSAPP_BRIDGE_BASE = (process.env.WHATSAPP_BRIDGE_BASE?.trim() || 'http://127.0.0.1:8080').replace(/\/$/, '')
export const WHATSAPP_BRIDGE_TOKEN = process.env.WHATSAPP_BRIDGE_TOKEN?.trim() || process.env.API_TOKEN?.trim() || null

export const AUTOREPLY_NOTIFY_WEBHOOK_URL = process.env.AUTOREPLY_NOTIFY_WEBHOOK_URL?.trim() || null
export const AUTOREPLY_NOTIFY_WEBHOOK_TOKEN = process.env.AUTOREPLY_NOTIFY_WEBHOOK_TOKEN?.trim() || null
export const AUTOREPLY_TELEGRAM_BOT_TOKEN = process.env.AUTOREPLY_TELEGRAM_BOT_TOKEN?.trim() || null
export const AUTOREPLY_TELEGRAM_CHAT_ID = process.env.AUTOREPLY_TELEGRAM_CHAT_ID?.trim() || null
export const AUTOREPLY_SLACK_WEBHOOK_URL = process.env.AUTOREPLY_SLACK_WEBHOOK_URL?.trim() || null
export const AUTOREPLY_SLACK_BOT_TOKEN = process.env.AUTOREPLY_SLACK_BOT_TOKEN?.trim() || null
export const AUTOREPLY_SLACK_CHANNEL = process.env.AUTOREPLY_SLACK_CHANNEL?.trim() || null
export const AUTOREPLY_NOTIFY_WA_TO = process.env.AUTOREPLY_NOTIFY_WA_TO?.trim() || null
export const AUTOREPLY_NOTIFY_WA_SESSION = process.env.AUTOREPLY_NOTIFY_WA_SESSION?.trim() || null

export const NOTIFY_CHANNELS = ['telegram', 'slack', 'whatsapp', 'webhook'] as const
export type NotifyChannel = (typeof NOTIFY_CHANNELS)[number]
export const AUTOREPLY_NOTIFY_CHANNEL: NotifyChannel | null = (() => {
  const raw = process.env.AUTOREPLY_NOTIFY_CHANNEL?.trim().toLowerCase() || null
  if (!raw) return null
  if (!(NOTIFY_CHANNELS as readonly string[]).includes(raw)) {
    throw new Error(`[autoreply/env] AUTOREPLY_NOTIFY_CHANNEL must be one of: ${NOTIFY_CHANNELS.join(', ')} (got "${raw}")`)
  }
  return raw as NotifyChannel
})()
export const AUTOREPLY_STYLE_CORPUS_PATH = process.env.AUTOREPLY_STYLE_CORPUS_PATH?.trim() || join(AUTOREPLY_DATA_DIR, 'style-corpus.md')
export const AUTOREPLY_CLAUDE_BIN = process.env.AUTOREPLY_CLAUDE_BIN?.trim() || 'claude'
export const AUTOREPLY_CODEX_BIN = process.env.AUTOREPLY_CODEX_BIN?.trim() || 'codex'
export const AUTOREPLY_MODEL = process.env.AUTOREPLY_MODEL?.trim() || 'sonnet'

export const LLM_PROVIDERS = ['claude-cli', 'codex-cli', 'anthropic', 'openai'] as const
export type LlmProvider = (typeof LLM_PROVIDERS)[number]
export const AUTOREPLY_LLM_PROVIDER: LlmProvider = (() => {
  const raw = process.env.AUTOREPLY_LLM_PROVIDER?.trim().toLowerCase() || 'claude-cli'
  if (!(LLM_PROVIDERS as readonly string[]).includes(raw)) {
    throw new Error(`[autoreply/env] AUTOREPLY_LLM_PROVIDER must be one of: ${LLM_PROVIDERS.join(', ')} (got "${raw}")`)
  }
  return raw as LlmProvider
})()
export const AUTOREPLY_LLM_API_KEY = process.env.AUTOREPLY_LLM_API_KEY?.trim() || null
export const AUTOREPLY_LLM_BASE_URL = (process.env.AUTOREPLY_LLM_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/$/, '')
export const AUTOREPLY_LLM_MODEL = process.env.AUTOREPLY_LLM_MODEL?.trim() || null
export const AUTOREPLY_MIN_CONFIDENCE = Number(process.env.AUTOREPLY_MIN_CONFIDENCE ?? '0.78')
export const AUTOREPLY_AUTO_SEND_COOLDOWN_MS = Number(process.env.AUTOREPLY_AUTO_SEND_COOLDOWN_MS ?? `${10 * 60 * 1000}`)
// Auto-sent replies wait a random time that grows with the message length,
// inside this window. Set both to 0 to send at once.
export const AUTOREPLY_REPLY_DELAY_MIN_MS = durationMs('AUTOREPLY_REPLY_DELAY_MIN_MS', 10_000)
export const AUTOREPLY_REPLY_DELAY_MAX_MS = durationMs('AUTOREPLY_REPLY_DELAY_MAX_MS', 5 * 60_000)
// Image understanding is opt-in: it sends incoming pictures to the Claude CLI.
export const AUTOREPLY_VISION = process.env.AUTOREPLY_VISION?.trim() === '1'
export const AUTOREPLY_ALLOW_GROUP_AUTO = process.env.AUTOREPLY_ALLOW_GROUP_AUTO === '1'
export const AUTOREPLY_WA_API_BASE = process.env.AUTOREPLY_WA_API_BASE?.trim()
  || `http://${process.env.HOST ?? '127.0.0.1'}:${process.env.PORT ?? '8080'}/v1`
export const AUTOREPLY_WA_API_TOKEN = process.env.AUTOREPLY_WA_API_TOKEN?.trim() || process.env.API_TOKEN?.trim() || null
export const AUTOREPLY_DEFAULT_SESSION = process.env.AUTOREPLY_DEFAULT_SESSION?.trim() || 'main'
export const AUTOREPLY_HISTORY_MESSAGE_LIMIT = process.env.AUTOREPLY_HISTORY_MESSAGE_LIMIT?.trim() || '50'
export const AUTOREPLY_PERSONAL_CONTEXT_LIMIT = Number(process.env.AUTOREPLY_PERSONAL_CONTEXT_LIMIT ?? '3')
export const AUTOREPLY_PERSONAL_CONTEXT_MAX_CHARS = Number(process.env.AUTOREPLY_PERSONAL_CONTEXT_MAX_CHARS ?? '2400')
export const AUTOREPLY_SECOND_BRAIN_ROOT = process.env.AUTOREPLY_SECOND_BRAIN_ROOT?.trim()
  || ''
