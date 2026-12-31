-- Capital Rider schema migration 0002: local rides, offers, messaging, safety, pricing, and wallets.
BEGIN;

CREATE TABLE IF NOT EXISTS ride_pricing (
  vehicle_type text PRIMARY KEY,
  minimum_fare numeric(12,2) NOT NULL,
  base_fare numeric(12,2) NOT NULL,
  per_km numeric(12,2) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rides (
  id bigserial PRIMARY KEY,
  driver_id bigint REFERENCES drivers(id) ON DELETE SET NULL,
  passenger_id bigint REFERENCES passenger_profiles(id) ON DELETE SET NULL,
  rider_name text NOT NULL,
  pickup_location_id text,
  dropoff_location_id text,
  pickup_location_name text,
  dropoff_location_name text,
  pickup_time timestamptz NOT NULL DEFAULT now(),
  driver_arrived_at timestamptz,
  passenger_coming_at timestamptz,
  car_type text NOT NULL,
  fare numeric(12,2) NOT NULL,
  requested_fare numeric(12,2),
  status text NOT NULL DEFAULT 'open',
  passenger_rating numeric(2,1),
  driver_rating numeric(2,1),
  passenger_experience text,
  passenger_feedback text,
  driver_experience text,
  driver_feedback text,
  payment_method text,
  estimated_distance_km numeric(10,3),
  actual_distance_km numeric(10,3),
  distance_source text,
  base_fare numeric(12,2),
  per_km_rate numeric(12,2),
  minimum_fare numeric(12,2),
  payment_status text NOT NULL DEFAULT 'not_due',
  tip_amount numeric(12,2) NOT NULL DEFAULT 0,
  driver_message text,
  commission_percent_snapshot numeric(5,2) NOT NULL DEFAULT 0,
  ride_pin text,
  pending_dropoff_location_id bigint REFERENCES locations(id) ON DELETE SET NULL,
  pending_estimated_distance_km numeric(10,3),
  pending_fare numeric(12,2),
  destination_change_status text,
  payment_issue_reason text,
  admin_adjustment_reason text,
  admin_original_distance_km numeric(10,3),
  admin_original_fare numeric(12,2),
  admin_adjusted_by text,
  admin_adjusted_at timestamptz,
  completed_at timestamptz,
  gps_pickup_departure_count integer NOT NULL DEFAULT 0,
  gps_destination_near_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ride_offers (
  id bigserial PRIMARY KEY,
  ride_id bigint NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  driver_id bigint NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  fare numeric(12,2) NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(ride_id, driver_id)
);

CREATE TABLE IF NOT EXISTS ride_messages (
  id bigserial PRIMARY KEY,
  ride_id bigint NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  sender_user_id text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ride_safety_events (
  id bigserial PRIMARY KEY,
  ride_id bigint NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  user_id text NOT NULL,
  actor_role text NOT NULL,
  event_type text NOT NULL,
  note text,
  lat double precision,
  lng double precision,
  status text NOT NULL DEFAULT 'open',
  reviewed_at timestamptz,
  reviewed_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ride_tips (
  id bigserial PRIMARY KEY,
  ride_id bigint NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  passenger_id bigint NOT NULL REFERENCES passenger_profiles(id) ON DELETE CASCADE,
  driver_id bigint REFERENCES drivers(id) ON DELETE SET NULL,
  amount numeric(12,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(ride_id, passenger_id)
);

CREATE TABLE IF NOT EXISTS wallet_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  commission_percent numeric(5,2) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS driver_wallets (
  driver_id bigint PRIMARY KEY REFERENCES drivers(id) ON DELETE CASCADE,
  balance numeric(12,2) NOT NULL DEFAULT 0,
  commission_due numeric(12,2) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS driver_wallet_transactions (
  id bigserial PRIMARY KEY,
  driver_id bigint NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  type text NOT NULL,
  amount numeric(12,2) NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  method text,
  reference text,
  ride_id bigint REFERENCES rides(id) ON DELETE SET NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE rides ADD COLUMN IF NOT EXISTS pickup_location_name text;
ALTER TABLE rides ADD COLUMN IF NOT EXISTS dropoff_location_name text;

COMMIT;
