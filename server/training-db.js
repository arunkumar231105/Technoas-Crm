// "Training Bot Dataset" — alag database (owner, 17 Nov 2026): AI Mapping me ek chat poori
// structure ho jaye aur reviewer use dekh/edit kar le, to "Save" par wo pakka version yahan aata
// hai — bot ki training ka saaf data. Production (app.*) me AI ki kachi copy rehti hai; yahan
// sirf wo jo insaan ne dekh kar save kiya.
//
// Connection: TRAINING_DATABASE_URL ho to wahi; warna DATABASE_URL me sirf DB ka naam badal kar
// 'training_bot_dataset' — wahi server, wahi decoinks login (validation-db.js wala tareeqa).
import pg from 'pg'

const SRC = process.env.TRAINING_DATABASE_URL
  || (process.env.DATABASE_URL || '').replace(/\/[^/?]+(\?|$)/, '/training_bot_dataset$1')

let pool = null
function getPool() {
  if (!SRC) return null
  if (!pool) pool = new pg.Pool({ connectionString: SRC, max: 3, connectionTimeoutMillis: 15000, query_timeout: 60000 })
  return pool
}
export const trainingConfigured = () => !!SRC

export async function tq(sql, params) {
  const p = getPool(); if (!p) throw new Error('Training Bot Dataset database is not configured')
  return p.query(sql, params)
}

/** Ek chat ka saved version (ya null). */
export async function loadChat(customerId) {
  const chat = (await tq(`SELECT * FROM public.chats WHERE customer_id = $1`, [customerId])).rows[0]
  if (!chat) return null
  const orders = (await tq(`SELECT seq, title, status FROM public.orders WHERE customer_id = $1 ORDER BY seq`, [customerId])).rows
  const rows = (await tq(`SELECT * FROM public.messages WHERE customer_id = $1 ORDER BY seq_no`, [customerId])).rows
  return { chat, orders, rows }
}

const NUM = (v) => (v === '' || v == null || !Number.isFinite(+v) ? null : +v)
const TXT = (v, n = 4000) => (v == null || String(v).trim() === '' ? null : String(v).slice(0, n))

/** Poori chat ek transaction me — purani saved copy hata kar nayi (chat + orders + har message). */
export async function saveChat({ customerId, customerName, printshopOrder, status, modelVersion, by, orders, rows }) {
  const p = getPool(); if (!p) throw new Error('Training Bot Dataset database is not configured')
  const c = await p.connect()
  try {
    await c.query('BEGIN')
    await c.query(`INSERT INTO public.chats (customer_id, customer_name, printshop_order, message_count, status, model_version, saved_by, saved_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7, now())
       ON CONFLICT (customer_id) DO UPDATE SET customer_name = EXCLUDED.customer_name, printshop_order = EXCLUDED.printshop_order,
         message_count = EXCLUDED.message_count, status = EXCLUDED.status, model_version = EXCLUDED.model_version,
         saved_by = EXCLUDED.saved_by, saved_at = now()`,
      [customerId, TXT(customerName, 200), TXT(printshopOrder, 60), rows.length, status === 'final' ? 'final' : 'draft', TXT(modelVersion, 80), TXT(by, 120)])
    await c.query(`DELETE FROM public.orders WHERE customer_id = $1`, [customerId])
    for (const o of orders || []) {
      if (!(NUM(o.seq) > 0)) continue
      await c.query(`INSERT INTO public.orders (customer_id, seq, title, status) VALUES ($1,$2,$3,$4)`, [customerId, Math.round(NUM(o.seq)), TXT(o.title, 200), TXT(o.status, 40)])
    }
    await c.query(`DELETE FROM public.messages WHERE customer_id = $1`, [customerId])
    let n = 0
    for (const r of rows) {
      n++
      await c.query(`INSERT INTO public.messages (message_id, customer_id, conversation_id, seq_no, ts, sender, agent_name, body,
          order_no, intent, purchase_intent, purchase_score, sentiment, urgency, signal, amount, currency, payment_method,
          stage_from, stage_to, next_action, summary, ai_suggested_reply, agent_reply, best_reply_choice, right_reply, edited, model_version)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28)`,
        [r.message_id, customerId, r.conversation_id || null, n, r.ts || null, ['customer', 'agent', 'system'].includes(r.sender) ? r.sender : 'agent',
         TXT(r.agent, 120), TXT(r.body, 8000), NUM(r.order_no) ? Math.round(NUM(r.order_no)) : null,
         TXT(r.intent, 60), TXT(r.purchase_intent, 60), NUM(r.score) != null ? Math.max(0, Math.min(100, Math.round(NUM(r.score)))) : null,
         TXT(r.sentiment, 20), TXT(r.urgency, 20), TXT(r.signal, 60), NUM(r.amount), TXT(r.currency, 8), TXT(r.payment_method, 40),
         TXT(r.stage_from, 40), TXT(r.stage_to, 40), TXT(r.action, 80), TXT(r.summary, 300), TXT(r.ai_reply), TXT(r.agent_reply),
         TXT(r.best_choice, 10), TXT(r.right_reply), !!r.edited, TXT(r.model_version, 80)])
    }
    await c.query('COMMIT')
    return (await tq(`SELECT status, saved_by, saved_at, message_count FROM public.chats WHERE customer_id = $1`, [customerId])).rows[0]
  } catch (e) { try { await c.query('ROLLBACK') } catch { /* ignore */ } throw e }
  finally { c.release() }
}

export async function datasetStats() {
  return (await tq(`SELECT count(*)::int AS chats, count(*) FILTER (WHERE status = 'final')::int AS final,
      COALESCE(sum(message_count), 0)::int AS messages FROM public.chats`)).rows[0]
}
