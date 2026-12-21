-- ========== EXTENSIONS ==========
CREATE EXTENSION IF NOT EXISTS pgcrypto;  -- gen_random_uuid() if needed

-- ========== AUTH & ROLES (M1) ==========
CREATE TABLE users (
  id            uuid PRIMARY KEY,
  role          text NOT NULL CHECK (role IN ('customer','restaurant','rider','admin')),
  email         text UNIQUE,                       -- NULL for eval-created actors
  password_hash text,                              -- NULL for eval-created actors
  is_eval       boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- Password login only works for accounts that have both an email and a hash.
  CHECK (is_eval OR (email IS NOT NULL AND password_hash IS NOT NULL))
);

CREATE TABLE customers (
  id   uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name text
);

CREATE TABLE restaurants (
  id   uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  lat  double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng  double precision NOT NULL CHECK (lng BETWEEN -180 AND 180)
);

CREATE TABLE riders (
  id            uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  capacity      int     NOT NULL DEFAULT 2 CHECK (capacity > 0),
  active_orders int     NOT NULL DEFAULT 0,
  online        boolean NOT NULL DEFAULT false,
  CHECK (active_orders >= 0 AND active_orders <= capacity)
);

-- API tokens (eval actors and logged-in users). Store only a hash of the token.
CREATE TABLE api_tokens (
  token_hash  text PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at  timestamptz
);
CREATE INDEX api_tokens_user ON api_tokens(user_id);

-- ========== LOCATION FALLBACK (M3) ==========
-- Redis GEO is the primary store. This holds the last known position,
-- written on status changes and used if Redis is empty after a restart.
CREATE TABLE rider_locations (
  rider_id   uuid PRIMARY KEY REFERENCES riders(id) ON DELETE CASCADE,
  lat        double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng        double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ========== ORDERS & STATE MACHINE (M2) ==========
CREATE TABLE orders (
  id               uuid PRIMARY KEY,
  customer_id      uuid NOT NULL REFERENCES customers(id),
  restaurant_id    uuid NOT NULL REFERENCES restaurants(id),
  rider_id         uuid REFERENCES riders(id),
  status           text NOT NULL CHECK (status IN
                     ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
  payment_status   text NOT NULL DEFAULT 'pending'
                     CHECK (payment_status IN ('pending','succeeded','failed')),
  total            numeric(10,2) NOT NULL CHECK (total > 0),
  pickup_lat       double precision NOT NULL,
  pickup_lng       double precision NOT NULL,
  dropoff_lat      double precision NOT NULL,
  dropoff_lng      double precision NOT NULL,
  idempotency_key  text NOT NULL,
  request_hash     text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_id, idempotency_key)
);

-- Customer's order list and lookups
CREATE INDEX orders_customer_created ON orders(customer_id, created_at DESC);

-- READY orders with no rider: the dispatch queue
CREATE INDEX orders_ready_unassigned ON orders(updated_at)
  WHERE status = 'READY' AND rider_id IS NULL;

-- A rider's live orders: used by offline handling, reconciliation, and support
CREATE INDEX orders_rider_active ON orders(rider_id)
  WHERE status IN ('ACCEPTED','READY','PICKED_UP');

-- Audit log of every transition (also feeds the support timeline tool)
CREATE TABLE order_events (
  id          bigserial PRIMARY KEY,
  order_id    uuid NOT NULL REFERENCES orders(id),
  from_status text,
  to_status   text NOT NULL,
  actor_id    uuid,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order ON order_events(order_id, created_at);

-- ========== DISPATCH (M4) ==========
CREATE TABLE offers (
  id           uuid PRIMARY KEY,
  order_id     uuid NOT NULL REFERENCES orders(id),
  rider_id     uuid NOT NULL REFERENCES riders(id),
  status       text NOT NULL CHECK (status IN ('pending','accepted','expired')),
  distance_m   double precision,
  expires_at   timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz
);

-- The database enforces the dispatch invariants:
CREATE UNIQUE INDEX one_pending_offer_per_order ON offers(order_id) WHERE status = 'pending';
CREATE UNIQUE INDEX one_pending_offer_per_rider ON offers(rider_id) WHERE status = 'pending';
CREATE UNIQUE INDEX one_accepted_offer_per_order ON offers(order_id) WHERE status = 'accepted';

-- Sweeper and dispatch lookups
CREATE INDEX offers_pending_expiry ON offers(expires_at) WHERE status = 'pending';
CREATE INDEX offers_order_history ON offers(order_id, rider_id);   -- "previously offered" check

-- ========== PAYMENTS (M6) ==========
CREATE TABLE payment_events (
  provider_event_id text PRIMARY KEY,   -- duplicate insert = replay, ignored
  type              text NOT NULL,
  order_id          uuid REFERENCES orders(id),
  amount            numeric(10,2),
  payload           jsonb NOT NULL,
  received_at       timestamptz NOT NULL DEFAULT now()
);

-- ========== DELAY CLASSIFICATION (M7) ==========
CREATE TABLE delay_reports (
  order_id   uuid NOT NULL REFERENCES orders(id),
  reason     text NOT NULL CHECK (reason IN
               ('RESTAURANT_SLOW','NO_RIDER','RIDER_PICKUP_WAIT','TRAFFIC','NONE')),
  details    jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (order_id, created_at)    -- keeps reclassification history
);

-- ========== RECONCILIATION (run in tests and simulator) ==========
-- Returns riders whose counter has drifted from the real number of live orders.
-- Must return zero rows after every test run.
CREATE VIEW rider_capacity_drift AS
SELECT r.id AS rider_id,
       r.active_orders,
       (SELECT count(*) FROM orders o
         WHERE o.rider_id = r.id
           AND o.status IN ('ACCEPTED','READY','PICKED_UP')) AS real_active,
       r.capacity
FROM riders r
WHERE r.active_orders <> (SELECT count(*) FROM orders o
                           WHERE o.rider_id = r.id
                             AND o.status IN ('ACCEPTED','READY','PICKED_UP'))
   OR r.active_orders > r.capacity;

-- Double-assignment check: must return zero rows after every test run.
CREATE VIEW double_assignment_check AS
SELECT order_id, count(*) AS accepted_count
FROM offers
WHERE status = 'accepted'
GROUP BY order_id
HAVING count(*) > 1;