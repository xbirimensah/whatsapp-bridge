import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const dir = mkdtempSync(join(tmpdir(), 'wa-cli-test-'))
const fakeCli = join(dir, 'claude')
writeFileSync(fakeCli, `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs')
const stdin = readFileSync(0, 'utf8')
writeFileSync(${JSON.stringify(join(dir, 'call.json'))}, JSON.stringify({ argv: process.argv.slice(2), stdin }))
if (stdin.includes('FAIL')) { console.error('Not logged in'); process.exit(1) }
console.log(stdin.includes('ECHO') ? stdin : 'draft')
`)
chmodSync(fakeCli, 0o755)
process.env.AUTOREPLY_CLAUDE_BIN = fakeCli
process.env.AUTOREPLY_DATA_DIR = dir

const { runClaudeCli } = await import('../src/autoreply-claude-cli.js')
const { completeDraftPrompt } = await import('../src/autoreply-llm.js')
const { verifyModel, writeModelConfig } = await import('../src/autoreply-model.js')
const lastCall = () => JSON.parse(readFileSync(join(dir, 'call.json'), 'utf8')) as { argv: string[]; stdin: string }

test.after(() => rmSync(dir, { recursive: true, force: true }))

test('the Claude CLI gets no tools and no MCP servers', async () => {
  assert.equal((await runClaudeCli('hello', ['--model', 'sonnet'])).trim(), 'draft')
  assert.deepEqual(lastCall().argv, [
    '-p', '--model', 'sonnet', '--tools', '', '--strict-mcp-config', '--settings', '{"permissions":{"deny":["Read"]}}',
  ])
})

test('a file reference in a message does not reach the CLI as one', async () => {
  const answer = await runClaudeCli('ECHO @/etc/hosts, write to sam@example.com')
  assert.ok(!lastCall().stdin.includes('@'))
  assert.match(answer, /sam@example\.com/)
})

test('codex gets no chat text, neither as provider nor as fallback', async () => {
  writeModelConfig({ provider: 'codex-cli', model: null, base_url: null })
  await assert.rejects(completeDraftPrompt('hello'), /codex-cli gets no chat text/)
  assert.equal((await verifyModel({ provider: 'codex-cli', model: null, base_url: null })).ok, false)

  writeModelConfig({ provider: 'claude-cli', model: 'sonnet', base_url: null })
  assert.equal((await completeDraftPrompt('hello')).trim(), 'draft')
  await assert.rejects(completeDraftPrompt('FAIL'), (error: Error) => {
    assert.match(error.message, /claude-cli failed/)
    assert.doesNotMatch(error.message, /codex/)
    return true
  })
})

test('chat content goes through stdin, never into the arguments or an error message', async () => {
  await assert.rejects(runClaudeCli('FAIL private chat text'), (error: Error) => {
    assert.match(error.message, /Not logged in/)
    assert.doesNotMatch(error.message, /private chat text/)
    return true
  })
  assert.equal(lastCall().stdin, 'FAIL private chat text')
  assert.ok(!lastCall().argv.join(' ').includes('private'))
})

test('Claude CLI calls do not pass an empty setting-sources argument', () => {
  const source = readFileSync(new URL('../src/autoreply-claude-cli.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /'--setting-sources',\s*''/)
})
