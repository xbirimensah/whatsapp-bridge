import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import test from 'node:test'

const dir = mkdtempSync(join(tmpdir(), 'wa-vision-test-'))
const callFile = join(dir, 'call.json')
const fakeCli = join(dir, 'claude')
writeFileSync(fakeCli, `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require('node:fs')
writeFileSync(${JSON.stringify(callFile)}, JSON.stringify({ argv: process.argv.slice(2), stdin: readFileSync(0, 'utf8') }))
console.log(JSON.stringify({ type: 'system', subtype: 'init' }))
console.log(JSON.stringify({ type: 'result', is_error: false, result: 'A cat\\n on a  sofa.' }))
`)
chmodSync(fakeCli, 0o755)
process.env.AUTOREPLY_CLAUDE_BIN = fakeCli
process.env.AUTOREPLY_VISION = ''

const { describeInboundMedia, frameArgs, isVisionInboundType, parseVisionResult, resolveMediaPath, sniffImageType } =
  await import('../src/autoreply-vision.js')
const { NO_TOOLS_ARGS } = await import('../src/autoreply-claude-cli.js')

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const picture = join(dir, 'photo.jpg')
writeFileSync(picture, JPEG)

test.after(() => rmSync(dir, { recursive: true, force: true }))

test('covers image, sticker, video and ptv only', () => {
  for (const type of ['image', 'IMAGE', 'sticker', 'video', 'ptv']) assert.equal(isVisionInboundType(type), true, type)
  for (const type of ['text', 'audio', 'document', '', null, undefined]) assert.equal(isVisionInboundType(type), false, String(type))
})

test('resolveMediaPath returns an absolute path only for existing files', () => {
  assert.equal(resolveMediaPath(relative(process.cwd(), picture)), picture)
  assert.equal(resolveMediaPath(join(dir, 'missing.jpg')), null)
  assert.equal(resolveMediaPath(null), null)
})

test('the image type comes from the bytes, not from the file name', () => {
  assert.equal(sniffImageType(JPEG), 'image/jpeg')
  assert.equal(sniffImageType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png')
  assert.equal(sniffImageType(Buffer.from('GIF89a')), 'image/gif')
  assert.equal(sniffImageType(Buffer.from('RIFF0000WEBPVP8 ')), 'image/webp')
  assert.equal(sniffImageType(Buffer.from('#EXTM3U\nhttp://example.com')), null)
  assert.equal(sniffImageType(Buffer.alloc(0)), null)
})

test('nothing is sent to the CLI unless vision is switched on', async () => {
  assert.equal(await describeInboundMedia({ mediaPath: picture, inboundType: 'image' }), null)
  assert.throws(() => readFileSync(callFile))
})

test('the picture goes in as data, without tools and without a file path', async () => {
  assert.equal(await describeInboundMedia({ mediaPath: picture, inboundType: 'image', enabled: true }), 'A cat on a sofa.')
  const { argv, stdin } = JSON.parse(readFileSync(callFile, 'utf8')) as { argv: string[]; stdin: string }
  assert.deepEqual(argv.slice(-NO_TOOLS_ARGS.length), [...NO_TOOLS_ARGS])
  assert.ok(!`${argv.join(' ')} ${stdin}`.includes(dir))
  const [image] = JSON.parse(stdin).message.content
  assert.deepEqual(image.source, { type: 'base64', media_type: 'image/jpeg', data: JPEG.toString('base64') })
})

test('a file that is not a picture stays undescribed', async () => {
  const fake = join(dir, 'fake.jpg')
  writeFileSync(fake, 'plain text')
  assert.equal(await describeInboundMedia({ mediaPath: fake, inboundType: 'image', enabled: true }), null)
})

test('an error result is not used as a description', () => {
  assert.equal(parseVisionResult(JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in' })), null)
  assert.equal(parseVisionResult('no json here'), null)
})

test('ffmpeg reads local MP4 only, so a disguised playlist cannot open other files', () => {
  const args = frameArgs('/tmp/clip.mp4', 1)
  const beforeInput = args.slice(0, args.indexOf('-i')).join(' ')
  assert.match(beforeInput, /-protocol_whitelist file/)
  assert.match(beforeInput, /-f mov/)
})
