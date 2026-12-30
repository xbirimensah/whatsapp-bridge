import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const PROBE = `
const { AUTOREPLY_STYLE_SEARCH_ENABLED } = await import('./src/autoreply-env.ts')
console.log(AUTOREPLY_STYLE_SEARCH_ENABLED)
`

function isStyleSearchEnabled(settings: Record<string, string>): boolean {
  const output = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', PROBE], {
    encoding: 'utf8',
    env: {
      ...process.env,
      AUTOREPLY_TOKEN: 'sidecar-token',
      AUTOREPLY_DATA_DIR: mkdtempSync(join(tmpdir(), 'style-gate-')),
      ...settings,
    },
  })
  return output.trim() === 'true'
}

test('the style search stays off until both Supabase settings are present', () => {
  assert.equal(isStyleSearchEnabled({ SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '' }), false)
  assert.equal(isStyleSearchEnabled({ SUPABASE_URL: 'https://supabase.test', SUPABASE_SERVICE_ROLE_KEY: '' }), false)
  assert.equal(isStyleSearchEnabled({ SUPABASE_URL: 'https://supabase.test', SUPABASE_SERVICE_ROLE_KEY: 'key' }), true)
})
