-- Shipping Planner (Dec 2026). One row per Printshop sales order made from the CRM.
-- The row is created the moment the order is saved (dates empty = "details needed");
-- the mandatory popup then fills delivery_requirement, commitment and order_type.
-- Customer, SO number, product type, qty and status are NOT copied: they are read
-- live from Printshop's own orders, so they can never drift.
CREATE TABLE IF NOT EXISTS app.shipping_planner (
  order_id             uuid PRIMARY KEY,
  conversation_id      text,
  delivery_requirement date,
  commitment           date,
  order_type           text,
  created_by           text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  details_by           text,
  details_at           timestamptz,
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_shipping_planner_dates ON app.shipping_planner (delivery_requirement, commitment);
GRANT SELECT, INSERT, UPDATE ON app.shipping_planner TO decoinks;
