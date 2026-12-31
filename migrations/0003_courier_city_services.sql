-- Capital Rider schema migration 0003: courier and city-to-city services.
BEGIN;

CREATE TABLE IF NOT EXISTS courier_orders (
  id bigserial PRIMARY KEY,
  passenger_id bigint REFERENCES passenger_profiles(id) ON DELETE SET NULL,
  driver_id bigint REFERENCES drivers(id) ON DELETE SET NULL,
  sender_name text NOT NULL,
  sender_phone text,
  receiver_name text NOT NULL,
  receiver_phone text NOT NULL,
  pickup_location_id text,
  dropoff_location_id text,
  pickup_location_name text,
  dropoff_location_name text,
  vehicle_type text NOT NULL,
  parcel_type text NOT NULL,
  weight_kg numeric(10,2),
  parcel_size text,
  description text,
  fare numeric(12,2) NOT NULL,
  payment_method text,
  status text NOT NULL DEFAULT 'open',
  delivery_mode text,
  pickup_instructions text,
  dropoff_instructions text,
  competitor_quote numeric(12,2),
  prohibited_items_confirmed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  accepted_at timestamptz,
  picked_up_at timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz
);

CREATE TABLE IF NOT EXISTS courier_stops (
  id bigserial PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES courier_orders(id) ON DELETE CASCADE,
  stop_order integer NOT NULL,
  location_id text,
  location_name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(order_id, stop_order)
);

CREATE TABLE IF NOT EXISTS courier_offers (
  id bigserial PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES courier_orders(id) ON DELETE CASCADE,
  driver_id bigint NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  offered_fare numeric(12,2) NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(order_id, driver_id)
);

CREATE TABLE IF NOT EXISTS city_to_city_driver_profiles (
  id bigserial PRIMARY KEY,
  user_id text NOT NULL UNIQUE,
  name text NOT NULL,
  phone text NOT NULL,
  city text NOT NULL,
  profile_photo_key text NOT NULL,
  license_number text NOT NULL,
  license_expiry date NOT NULL,
  license_front_key text NOT NULL,
  license_back_key text NOT NULL,
  vehicle_brand text NOT NULL,
  vehicle_model text NOT NULL,
  model_year integer NOT NULL,
  vehicle_color text NOT NULL,
  vehicle_number text NOT NULL,
  vehicle_photo_keys text[] NOT NULL DEFAULT ARRAY[]::text[],
  vehicle_document_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  rejection_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS city_to_city_trips (
  id bigserial PRIMARY KEY,
  passenger_id bigint NOT NULL REFERENCES passenger_profiles(id) ON DELETE CASCADE,
  passenger_name text NOT NULL,
  passenger_phone text NOT NULL,
  pickup_city text NOT NULL,
  dropoff_city text NOT NULL,
  pickup_address text NOT NULL,
  dropoff_address text NOT NULL,
  travel_date date NOT NULL,
  travel_time text NOT NULL,
  passengers integer NOT NULL DEFAULT 1,
  luggage text,
  vehicle_class text NOT NULL DEFAULT 'Any Car',
  passenger_offer numeric(12,2) NOT NULL,
  status text NOT NULL DEFAULT 'open',
  driver_profile_id bigint REFERENCES city_to_city_driver_profiles(id) ON DELETE SET NULL,
  accepted_fare numeric(12,2),
  assigned_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS city_to_city_offers (
  id bigserial PRIMARY KEY,
  trip_id bigint NOT NULL REFERENCES city_to_city_trips(id) ON DELETE CASCADE,
  driver_profile_id bigint NOT NULL REFERENCES city_to_city_driver_profiles(id) ON DELETE CASCADE,
  offered_fare numeric(12,2) NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(trip_id, driver_profile_id)
);

CREATE TABLE IF NOT EXISTS service_controls (
  service_key text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
