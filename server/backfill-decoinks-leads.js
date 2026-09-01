import pg from 'pg'
import { createHash } from 'node:crypto'

const { Pool } = pg

/**
 * Mirror CRM conversations into Decoinks leads.
 *
 * Runs from cron every two minutes, so a new Facebook or Instagram conversation
 * shows up in Decoinks within a couple of minutes of arriving.
 *
 * Two things this used to get wrong, both found on 2026-09-01 when Decoinks
 * reported 300 new leads in a single day:
 *
 * 1. It read conversations through the CRM's in-memory `getAll()`, whose loader
 *    only keeps rows with a non-empty `extra` — which silently hid 593 of the
 *    2808 conversations, every one of them from June. Decoinks could never
 *    agree with the CRM's own count. This now reads `app.conversations`
 *    directly, so every conversation is considered.
 *
 * 2. It stamped `created_at` with `now()` — the moment the row happened to be
 *    inserted, not when the conversation began. A sync that fell behind for a
 *    week therefore dated a week of conversations to the day it caught up, and
 *    the dashboard read 300 leads on one day when the CRM had only 15. The
 *    conversation's own `created_at` is used now, so a gap in the sync can no
 *    longer distort history, and an existing row's date is corrected when it
 *    disagrees.
 *
 * Reading in SQL rather than loading the whole CRM into memory also takes this
 * from ~82,000 rows per run to one query.
 */

const crmPool = new Pool({ connectionString: process.env.DATABASE_URL })
const decoinksPool = new Pool({ connectionString: process.env.DECOINKS_DATABASE_URL })

const DRY = process.argv.includes('--dry-run')

function sourceToDecoinksSource(channel) {
  if (channel === 'Facebook') return 'Facebook Messenger'
  if (channel === 'Instagram') return 'Instagram'
  if (channel === 'WhatsApp') return 'WhatsApp'
  if (channel === 'Email') return 'Email'
  return 'Website'
}

/**
 * The lead's id and number are derived from the conversation's `legacy_id`
 * exactly as before. They must stay stable: change how either is built and the
 * next run inserts a second copy of every lead instead of updating the first.
 */
function stableUuidFromText(text) {
  const h = createHash('md5').update(String(text)).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}

const CONVERSATIONS = `
  SELECT c.legacy_id                    AS id,
         c.intent_primary               AS name,
         c.channel,
         c.extra->>'company'            AS company,
         c.extra->>'phone'              AS phone,
         c.created_at,
         COALESCE(m.cnt, 0)::int        AS message_count,
         COALESCE(m.last_text, '')      AS last_message
    FROM app.conversations c
    LEFT JOIN LATERAL (
      SELECT COUNT(*) AS cnt,
             (SELECT body FROM app.messages b
               WHERE b.conversation_id = c.conversation_id
                 AND NULLIF(b.body, '') IS NOT NULL
               ORDER BY b.sent_at DESC NULLS LAST LIMIT 1) AS last_text
        FROM app.messages m1 WHERE m1.conversation_id = c.conversation_id
    ) m ON TRUE
   WHERE c.legacy_id IS NOT NULL`

const UPSERT = `
  INSERT INTO public.leads (
    id, lead_number, source, description, stage, status,
    customer_name, supplier_name, company_name, phone, communication_channel,
    last_message, message_count, created_at, updated_at
  )
  VALUES ($1, $2, $3, $4, 'initiated', 'New', $5, $5, $6, $7, $8, $9, $10, $11, now())
  ON CONFLICT (id) DO UPDATE SET
    customer_name = COALESCE(EXCLUDED.customer_name, public.leads.customer_name),
    supplier_name = COALESCE(EXCLUDED.supplier_name, public.leads.supplier_name),
    company_name  = COALESCE(EXCLUDED.company_name,  public.leads.company_name),
    phone         = COALESCE(EXCLUDED.phone,         public.leads.phone),
    communication_channel = EXCLUDED.communication_channel,
    last_message  = COALESCE(NULLIF(EXCLUDED.last_message, ''), public.leads.last_message),
    message_count = EXCLUDED.message_count,
    -- Correct a date this script got wrong before. Only ever moves the lead
    -- back to when its conversation actually began; a lead entered by hand has
    -- no CRM id and is never touched by this statement at all.
    created_at    = LEAST(public.leads.created_at, EXCLUDED.created_at),
    updated_at    = now()
  WHERE
    public.leads.customer_name IS DISTINCT FROM COALESCE(EXCLUDED.customer_name, public.leads.customer_name)
    OR public.leads.supplier_name IS DISTINCT FROM COALESCE(EXCLUDED.supplier_name, public.leads.supplier_name)
    OR public.leads.company_name IS DISTINCT FROM COALESCE(EXCLUDED.company_name, public.leads.company_name)
    OR public.leads.phone IS DISTINCT FROM COALESCE(EXCLUDED.phone, public.leads.phone)
    OR public.leads.communication_channel IS DISTINCT FROM EXCLUDED.communication_channel
    OR public.leads.last_message IS DISTINCT FROM COALESCE(NULLIF(EXCLUDED.last_message, ''), public.leads.last_message)
    OR public.leads.message_count IS DISTINCT FROM EXCLUDED.message_count
    OR public.leads.created_at IS DISTINCT FROM LEAST(public.leads.created_at, EXCLUDED.created_at)`

async function main() {
  const { rows: conversations } = await crmPool.query(CONVERSATIONS)

  if (DRY) {
    const { rows: before } = await decoinksPool.query(
      `SELECT count(*)::int AS leads,
              count(*) FILTER (WHERE lead_number LIKE 'CRM-%')::int AS from_crm
         FROM public.leads WHERE deleted_at IS NULL`)
    const ids = conversations.map(c => stableUuidFromText(`crm:${c.id}`))
    const { rows: missing } = await decoinksPool.query(
      `SELECT count(*)::int AS n FROM unnest($1::uuid[]) AS t(id)
        WHERE NOT EXISTS (SELECT 1 FROM public.leads l WHERE l.id = t.id)`, [ids])
    const { rows: wrongDate } = await decoinksPool.query(
      `SELECT count(*)::int AS n FROM public.leads l
        JOIN unnest($1::uuid[], $2::timestamptz[]) AS t(id, ts) ON t.id = l.id
       WHERE l.created_at > t.ts + interval '1 hour'`,
      [ids, conversations.map(c => c.created_at)])

    console.log(`DRY RUN — nothing will be written`)
    console.log(`  CRM conversations         : ${conversations.length}`)
    console.log(`  Decoinks leads now        : ${before[0].leads} (${before[0].from_crm} from the CRM)`)
    console.log(`  Would be created          : ${missing[0].n}`)
    console.log(`  Dates that would be fixed : ${wrongDate[0].n}`)
    await Promise.all([crmPool.end(), decoinksPool.end()])
    return
  }

  let synced = 0
  for (const conv of conversations) {
    await decoinksPool.query(UPSERT, [
      stableUuidFromText(`crm:${conv.id}`),
      `CRM-${String(conv.id).replace(/[^a-zA-Z0-9]/g, '-').slice(0, 24)}`,
      sourceToDecoinksSource(conv.channel),
      `Imported from Technocas CRM conversation ${conv.id}`,
      conv.name || 'No customer',
      conv.company || null,
      conv.phone || null,
      conv.channel || 'CRM',
      conv.last_message,
      conv.message_count,
      conv.created_at,
    ])
    synced++
  }

  console.log(`Synced ${synced} conversations to Decoinks leads`)
  await Promise.all([crmPool.end(), decoinksPool.end()])
}

main().catch(async err => {
  console.error(err)
  await Promise.all([crmPool.end().catch(() => {}), decoinksPool.end().catch(() => {})])
  process.exit(1)
})
