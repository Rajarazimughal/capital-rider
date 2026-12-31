-- Capital Rider migration 005: safe uniqueness constraints for upsert keys.
-- Existing duplicate rows are never changed or deleted. A unique index is created
-- only when the target key is currently duplicate-free; otherwise a NOTICE is raised.
BEGIN;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM passenger_profiles GROUP BY user_id HAVING COUNT(*) > 1) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS passenger_profiles_user_id_uq ON passenger_profiles(user_id);
  ELSE
    RAISE NOTICE 'Skipped passenger_profiles(user_id) unique index: duplicate values exist.';
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM passenger_saved_locations GROUP BY passenger_id,location_id HAVING COUNT(*) > 1) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS passenger_saved_locations_pair_uq_idx ON passenger_saved_locations(passenger_id,location_id);
  ELSE
    RAISE NOTICE 'Skipped passenger_saved_locations pair unique index: duplicate pairs exist.';
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ride_offers GROUP BY ride_id,driver_id HAVING COUNT(*) > 1) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS ride_offers_pair_uq_idx ON ride_offers(ride_id,driver_id);
  ELSE
    RAISE NOTICE 'Skipped ride_offers pair unique index: duplicate pairs exist.';
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ride_tips GROUP BY ride_id,passenger_id HAVING COUNT(*) > 1) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS ride_tips_pair_uq_idx ON ride_tips(ride_id,passenger_id);
  ELSE
    RAISE NOTICE 'Skipped ride_tips pair unique index: duplicate pairs exist.';
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM courier_offers GROUP BY order_id,driver_id HAVING COUNT(*) > 1) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS courier_offers_pair_uq_idx ON courier_offers(order_id,driver_id);
  ELSE
    RAISE NOTICE 'Skipped courier_offers pair unique index: duplicate pairs exist.';
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM city_to_city_driver_profiles GROUP BY user_id HAVING COUNT(*) > 1) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS city_to_city_driver_profiles_user_uq_idx ON city_to_city_driver_profiles(user_id);
  ELSE
    RAISE NOTICE 'Skipped city_to_city_driver_profiles(user_id) unique index: duplicate values exist.';
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM city_to_city_offers GROUP BY trip_id,driver_profile_id HAVING COUNT(*) > 1) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS city_to_city_offers_pair_uq_idx ON city_to_city_offers(trip_id,driver_profile_id);
  ELSE
    RAISE NOTICE 'Skipped city_to_city_offers pair unique index: duplicate pairs exist.';
  END IF;
END $$;

COMMIT;
