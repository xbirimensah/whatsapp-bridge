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
console.log('draft')
`)
chmodSync(fakeCli, 0o755)
process.env.AUTOREPLY_CLAUDE_BIN = fakeCli

const { runClaudeCli } = await import('../src/autoreply-claude-cli.js')
const lastCall = () => JSON.parse(readFileSync(join(dir, 'call.json'), 'utf8')) as { argv: string[]; stdin: string }

test.after(() => rmSync(dir, { recursive: true, force: true }))

test('the Claude CLI gets no tools and no MCP servers', async () => {
  assert.equal((await runClaudeCli('hello', ['--model', 'sonnet'])).trim(), 'draft')
  assert.deepEqual(lastCall().argv, ['-p', '--model', 'sonnet', '--tools', '', '--strict-mcp-config'])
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
