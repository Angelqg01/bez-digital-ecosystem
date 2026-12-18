-- Migration 030: los pedidos del puente aceptan cualquier plataforma, y los estados que los adaptadores ya usaban.
--
-- `bridge_orders.platform` era un ENUM cerrado (vinted, amazon, ebay, other), pero los adaptadores crean pedidos de `airbnb` y el
-- puente admite maersk, fedex, dhl…: el INSERT fallaba, y el parche de «guardar como other» hacía chocar en el índice único
-- (platform, external_order_id) a dos plataformas con el mismo id externo. Pasa a texto con un CHECK de formato (el conjunto de
-- plataformas es abierto, lo decide el adaptador).
--
-- Se añaden los estados que el modelo de Mongo admitía y los adaptadores escriben: un pedido pagado a la espera de envío
-- (`pending_shipment`) y un pago cancelado sin reembolso (`cancelled`).
-- Revertir: no hay vuelta atrás limpia para los valores de ENUM; la columna puede volver a ENUM sólo si todas las plataformas existentes están en él.

ALTER TABLE bridge_orders ALTER COLUMN platform TYPE VARCHAR(30) USING platform::text;
ALTER TABLE bridge_orders DROP CONSTRAINT IF EXISTS ck_bridge_orders_platform;
ALTER TABLE bridge_orders ADD CONSTRAINT ck_bridge_orders_platform CHECK (platform ~ '^[a-z0-9_-]{2,30}$');
DROP TYPE IF EXISTS bridge_platform;

ALTER TYPE order_status ADD VALUE IF NOT EXISTS 'pending_shipment';
ALTER TYPE payment_order_status ADD VALUE IF NOT EXISTS 'cancelled';

-- Para atribuir los ingresos del puente a quien los generó (las rutas de ingresos filtraban por nadie).
CREATE INDEX IF NOT EXISTS idx_bridge_orders_api_key ON bridge_orders (api_key_id);
CREATE INDEX IF NOT EXISTS idx_bridge_orders_paid ON bridge_orders (payment_status, created_at DESC);
