import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from 'better-sqlite3'

import { AUTOREPLY_STYLE_CORPUS_PATH } from './autoreply-env.js'

const DEFAULT_MESSAGE_LIMIT = 1200

function parseMessageLimit(): number {
  const raw = Number(process.argv[2] ?? DEFAULT_MESSAGE_LIMIT)
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_MESSAGE_LIMIT
}

function buildWhatsAppSection(waLimit: number): string {
  const db = new Database('./data/wa.db', { readonly: true })
  try {
    const counts = db.prepare(`
      SELECT
        COUNT(*) AS total_messages,
        SUM(CASE WHEN direction='out' THEN 1 ELSE 0 END) AS outbound_messages,
        SUM(CASE WHEN direction='out' AND (COALESCE(body, transcript) IS NOT NULL) THEN 1 ELSE 0 END) AS outbound_with_text,
        COUNT(DISTINCT CASE WHEN direction='out' THEN chat_jid END) AS outbound_chats
      FROM messages
    `).get() as {
      total_messages: number
      outbound_messages: number
      outbound_with_text: number
      outbound_chats: number
    }

    const rows = db.prepare(`
      SELECT
        id,
        ts,
        chat_jid,
        type,
        COALESCE(body, transcript) AS content,
        transcript
      FROM messages
      WHERE direction='out'
        AND COALESCE(body, transcript) IS NOT NULL
        AND TRIM(COALESCE(body, transcript)) != ''
      ORDER BY ts DESC
      LIMIT ?
    `).all(waLimit) as Array<{
      id: string
      ts: number
      chat_jid: string
      type: string
      content: string
      transcript: string | null
    }>

    const header = [
      '## WhatsApp outbound corpus',
      '',
      `- total_messages: ${counts.total_messages}`,
      `- outbound_messages: ${counts.outbound_messages}`,
      `- outbound_with_text: ${counts.outbound_with_text}`,
      `- outbound_chats: ${counts.outbound_chats}`,
      `- sampled_messages: ${rows.length}`,
      '',
      'Recent outbound samples (newest first):',
      '',
    ]

    const samples = rows.map((row) => {
      const clean = row.content.replace(/\s+/g, ' ').trim()
      return `- ts=${row.ts} chat=${row.chat_jid} type=${row.type} text=${JSON.stringify(clean)}`
    })

    return [...header, ...samples].join('\n')
  } finally {
    db.close()
  }
}

function main(): void {
  const waLimit = parseMessageLimit()
  const generatedAt = new Date().toISOString()

  const sections = [
    '# Operator autoreply style corpus',
    '',
    `Generated at: ${generatedAt}`,
    '',
    'This corpus is intended for local style-learning and draft/autoreply generation.',
    '',
    buildWhatsAppSection(waLimit),
    '',
  ]

  mkdirSync(dirname(AUTOREPLY_STYLE_CORPUS_PATH), { recursive: true })
  writeFileSync(AUTOREPLY_STYLE_CORPUS_PATH, sections.join('\n'))
  console.log(JSON.stringify({
    ok: true,
    output_path: AUTOREPLY_STYLE_CORPUS_PATH,
    wa_limit: waLimit,
    generated_at: generatedAt,
  }, null, 2))
}

try {
  main()
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}
