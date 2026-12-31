-- Capital Rider schema migration 0001: identity, profiles, locations, admin, and driver records.
BEGIN;

CREATE TABLE IF NOT EXISTS account_preferences (
  user_id text PRIMARY KEY,
  preferred_mode text NOT NULL DEFAULT 'passenger',
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS passenger_profiles (
  id bigserial PRIMARY KEY,
  user_id text UNIQUE,
  name text NOT NULL,
  mobile text,
  photo text,
  rating numeric(3,2),
  auto_accept_driver boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS passenger_profiles_user_id_uidx ON passenger_profiles(user_id) WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS emergency_contacts (
  id bigserial PRIMARY KEY,
  user_id text NOT NULL,
  name text NOT NULL,
  phone text NOT NULL,
  relationship text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS emergency_contacts_user_created_idx ON emergency_contacts(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS locations (
  id bigserial PRIMARY KEY,
  name text NOT NULL,
  area text,
  lat double precision,
  lng double precision,
  owner_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT locations_lat_range CHECK (lat IS NULL OR lat BETWEEN -90 AND 90),
  CONSTRAINT locations_lng_range CHECK (lng IS NULL OR lng BETWEEN -180 AND 180)
);

CREATE TABLE IF NOT EXISTS passenger_saved_locations (
  id bigserial PRIMARY KEY,
  passenger_id bigint NOT NULL REFERENCES passenger_profiles(id) ON DELETE CASCADE,
  location_id bigint NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
  label text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(passenger_id, location_id)
);

CREATE TABLE IF NOT EXISTS driver_applications (
  id bigserial PRIMARY KEY,
  applicant_user_id text NOT NULL,
  name text NOT NULL,
  phone text NOT NULL,
  city text,
  date_of_birth date,
  gender text,
  profile_photo_key text,
  cnic_number text,
  cnic_front_key text,
  cnic_back_key text,
  license_number text,
  license_key text,
  license_back_key text,
  license_expiry date,
  car_type text,
  vehicle_brand text,
  car_model text,
  model_year integer,
  vehicle_color text,
  car_number text,
  vehicle_photo_keys text[] NOT NULL DEFAULT ARRAY[]::text[],
  vehicle_document_key text,
  jazzcash_number text,
  easypaisa_number text,
  status text NOT NULL DEFAULT 'pending',
  rejection_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS drivers (
  id bigserial PRIMARY KEY,
  name text NOT NULL,
  car_type text,
  car_model text,
  car_number text,
  phone text,
  jazzcash_number text,
  easypaisa_number text,
  rating numeric(3,2) NOT NULL DEFAULT 5,
  availability text NOT NULL DEFAULT 'offline',
  approval_status text NOT NULL DEFAULT 'pending',
  lat double precision,
  lng double precision,
  photo text,
  accepts_rides boolean NOT NULL DEFAULT true,
  accepts_courier boolean NOT NULL DEFAULT true,
  vehicle_brand text,
  model_year integer,
  vehicle_color text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT drivers_lat_range CHECK (lat IS NULL OR lat BETWEEN -90 AND 90),
  CONSTRAINT drivers_lng_range CHECK (lng IS NULL OR lng BETWEEN -180 AND 180)
);

CREATE TABLE IF NOT EXISTS files (
  key text PRIMARY KEY,
  owner_id text,
  content_type text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin_console_credentials (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  mobile text NOT NULL,
  pin_salt text NOT NULL,
  pin_hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS admin_decision_audit (
  id bigserial PRIMARY KEY,
  application_id bigint REFERENCES driver_applications(id) ON DELETE SET NULL,
  driver_id bigint REFERENCES drivers(id) ON DELETE SET NULL,
  decision text NOT NULL,
  reason text,
  decided_by text,
  decided_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_feedback (
  id bigserial PRIMARY KEY,
  user_id text,
  role text,
  category text,
  message text NOT NULL,
  ride_id bigint,
  status text NOT NULL DEFAULT 'new',
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
