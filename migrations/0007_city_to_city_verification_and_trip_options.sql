BEGIN;
ALTER TABLE city_to_city_driver_profiles
  ALTER COLUMN profile_photo_key DROP NOT NULL,
  ALTER COLUMN license_number DROP NOT NULL,
  ALTER COLUMN license_expiry DROP NOT NULL,
  ALTER COLUMN license_front_key DROP NOT NULL,
  ALTER COLUMN license_back_key DROP NOT NULL;
ALTER TABLE city_to_city_driver_profiles
  ADD COLUMN IF NOT EXISTS date_of_birth date,
  ADD COLUMN IF NOT EXISTS cnic_number text,
  ADD COLUMN IF NOT EXISTS cnic_front_key text,
  ADD COLUMN IF NOT EXISTS cnic_back_key text;
ALTER TABLE city_to_city_trips
  ADD COLUMN IF NOT EXISTS is_shared boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'Cash';
COMMIT;