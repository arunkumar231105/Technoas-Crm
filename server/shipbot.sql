-- Shipping Bot: per-chat auto-tracking toggle + the messages it prepared or sent.
-- Run as postgres (the CRM's `decoinks` role cannot CREATE in schema app):
--   docker exec -i decoinks_postgres psql -U postgres decoinks_db < server/shipbot.sql
-- Additive and idempotent. No row in shipbot_chat = toggle OFF (the default).
CREATE TABLE IF NOT EXISTS app.shipbot_chat (
  conversation_id uuid PRIMARY KEY REFERENCES app.conversations(conversation_id) ON DELETE CASCADE,
  enabled         boolean NOT NULL DEFAULT false,
  updated_by      text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS app.shipbot_events (
  id              bigserial PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES app.conversations(conversation_id) ON DELETE CASCADE,
  shipment_id     uuid,
  tracking_number text,
  order_number    text,
  kind            text NOT NULL,              -- 'reply' (customer asked) | 'status' (carrier moved)
  status_key      text,                       -- label | transit | out_for_delivery | delivered | exception | ask_order
  msg_id          uuid,                       -- the inbound message a 'reply' answers
  text            text NOT NULL,
  state           text NOT NULL,              -- sent | pending | dismissed | superseded | failed
  mode            text,                       -- auto | human
  note            text,
  sent_by         text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_shipbot_status ON app.shipbot_events (conversation_id, shipment_id, status_key) WHERE kind = 'status';
CREATE UNIQUE INDEX IF NOT EXISTS uq_shipbot_msg ON app.shipbot_events (msg_id) WHERE msg_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_shipbot_pending ON app.shipbot_events (conversation_id) WHERE state = 'pending';
-- What the worker last saw of each shipment, so only a real change speaks.
CREATE TABLE IF NOT EXISTS app.shipbot_shipment_state (
  shipment_id uuid PRIMARY KEY,
  status_key  text,
  seen_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS app.shipbot_kv (key text PRIMARY KEY, value text, updated_at timestamptz NOT NULL DEFAULT now());
GRANT SELECT, INSERT, UPDATE, DELETE ON app.shipbot_chat, app.shipbot_events, app.shipbot_shipment_state, app.shipbot_kv TO decoinks;
GRANT USAGE, SELECT ON SEQUENCE app.shipbot_events_id_seq TO decoinks;
-- Printshop's bell must show the bot's notice kinds (current list preserved).
INSERT INTO public.notification_state (key, value)
SELECT 'enabled_types', '["payment_received","claim","carrier_action","shipbot_draft","shipbot_failed"]'
WHERE NOT EXISTS (SELECT 1 FROM public.notification_state WHERE key = 'enabled_types');
GRANT USAGE ON SEQUENCE public.notifications_id_seq TO decoinks;  -- so the CRM bot can raise bell notices
