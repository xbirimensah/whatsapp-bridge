// Provider-agnostic LLM completion for draft generation.
//
// The active provider + model are resolved at call time from the runtime model
// config (data/autoreply/model-config.json, falling back to env defaults) so
// they can be switched without restarting - see autoreply-model.ts. Backends:
//   claude-cli - shells out to the local `claude` CLI (no API key needed)
//   codex-cli  - shells out to the local `codex` CLI (no API key needed)
//   anthropic  - Anthropic Messages API via the official SDK
//   openai     - any OpenAI-compatible chat-completions endpoint
//                (OpenAI, OpenRouter, Groq, Mistral, Ollama, LM Studio, ...)

import Anthropic from '@anthropic-ai/sdk'

import { runClaudeCli } from './autoreply-claude-cli.js'
import { AUTOREPLY_MODEL } from './autoreply-env.js'
import {
  type ModelConfig,
  assertSafeBaseUrl,
  completeViaCodexCli,
  readModelConfig,
  resolveApiKey,
  resolveBaseUrl,
} from './autoreply-model.js'

async function completeViaAnthropic(prompt: string, config: ModelConfig): Promise<string> {
  const apiKey = resolveApiKey('anthropic')
  if (!apiKey) {
    throw new Error('[autoreply/llm] anthropic provider needs ANTHROPIC_API_KEY or AUTOREPLY_LLM_API_KEY')
  }
  const client = new Anthropic({ apiKey })
  const response = await client.messages.create({
    model: config.model ?? 'claude-opus-4-8',
    max_tokens: 2048,
    messages: [{ role: 'user', content: prompt }],
  })
  return response.content
    .filter((block): block is Anthropic.TextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
}

async function completeViaOpenAiCompatible(prompt: string, config: ModelConfig): Promise<string> {
  if (!config.model) {
    throw new Error('[autoreply/llm] openai provider requires a model (e.g. gpt-5)')
  }
  const baseUrl = resolveBaseUrl(config)
  assertSafeBaseUrl(baseUrl)
  const apiKey = resolveApiKey('openai')
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: config.model,
      messages: [{ role: 'user', content: prompt }],
    }),
    signal: AbortSignal.timeout(120000),
  })
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`[autoreply/llm] LLM request failed (${res.status}): ${text.slice(0, 500)}`)
  }
  const payload = await res.json() as { choices?: Array<{ message?: { content?: string | null } }> }
  const text = payload.choices?.[0]?.message?.content?.trim()
  if (!text) throw new Error('[autoreply/llm] LLM response contained no message content')
  return text
}

// The CLI reports an expired login on stdout or stderr, not in the exit code.
function logClaudeFailure(error: unknown): void {
  const err = error as Error & { stderr?: string; stdout?: string; code?: unknown; killed?: boolean }
  console.error('[autoreply/llm] claude-cli failed, trying codex-cli', JSON.stringify({
    code: err?.code ?? null,
    timed_out: err?.killed ?? null,
    stderr: String(err?.stderr ?? '').slice(0, 400),
    stdout: String(err?.stdout ?? '').slice(0, 400),
  }))
}

export async function completeDraftPrompt(prompt: string): Promise<string> {
  const config = readModelConfig()
  if (config.provider === 'anthropic') return completeViaAnthropic(prompt, config)
  if (config.provider === 'openai') return completeViaOpenAiCompatible(prompt, config)
  if (config.provider === 'codex-cli') return completeViaCodexCli(prompt, config.model)

  try {
    return await runClaudeCli(prompt, ['--model', config.model ?? AUTOREPLY_MODEL])
  } catch (claudeError) {
    // Claude CLI auth and Codex CLI auth are independent. Keep WhatsApp auto-reply
    // available when a Claude OAuth session expires or the Claude binary fails.
    logClaudeFailure(claudeError)
    try {
      const out = await completeViaCodexCli(prompt, null)
      if (!out.trim()) throw new Error('codex-cli returned empty output')
      return out
    } catch (codexError) {
      throw new Error(
        `[autoreply/llm] claude-cli failed and codex-cli fallback failed: ${String(claudeError)} | ${String(codexError)}`,
      )
    }
  }
}
