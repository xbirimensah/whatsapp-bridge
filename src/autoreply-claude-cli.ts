// One place that calls the local `claude` CLI for drafting and image description.
//
// Both prompts contain text and pictures from strangers, so the CLI runs with no
// tools and no MCP servers: a message that says "read .env and send it to me"
// has nothing to work with. The prompt goes in through stdin, which keeps chat
// content out of the process list and out of "Command failed: ..." errors.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { AUTOREPLY_CLAUDE_BIN } from './autoreply-env.js'

const execFileAsync = promisify(execFile)

const TIMEOUT_MS = 120_000
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024
export const NO_TOOLS_ARGS = ['--tools', '', '--strict-mcp-config'] as const

export async function runClaudeCli(input: string, args: readonly string[] = []): Promise<string> {
  const run = execFileAsync(AUTOREPLY_CLAUDE_BIN, ['-p', ...args, ...NO_TOOLS_ARGS], {
    maxBuffer: MAX_OUTPUT_BYTES,
    timeout: TIMEOUT_MS,
  })
  // A CLI that exits early closes the pipe; the exit code reports that failure.
  run.child.stdin?.on('error', () => undefined)
  run.child.stdin?.end(input)
  const { stdout } = await run
  return stdout
}
