-- Capital Rider schema migration 0004: supporting indexes and initial configuration.
BEGIN;

CREATE INDEX IF NOT EXISTS locations_owner_idx ON locations(owner_user_id);
CREATE INDEX IF NOT EXISTS drivers_phone_idx ON drivers(phone);
CREATE INDEX IF NOT EXISTS drivers_dispatch_idx ON drivers(approval_status, availability, accepts_rides, accepts_courier);
CREATE INDEX IF NOT EXISTS driver_applications_user_created_idx ON driver_applications(applicant_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS driver_applications_phone_status_idx ON driver_applications(phone, status);
CREATE INDEX IF NOT EXISTS rides_passenger_created_idx ON rides(passenger_id, id DESC);
CREATE INDEX IF NOT EXISTS rides_driver_created_idx ON rides(driver_id, id DESC);
CREATE INDEX IF NOT EXISTS rides_status_pickup_idx ON rides(status, pickup_time DESC);
CREATE INDEX IF NOT EXISTS ride_offers_driver_status_idx ON ride_offers(driver_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS ride_messages_ride_created_idx ON ride_messages(ride_id, created_at);
CREATE INDEX IF NOT EXISTS ride_safety_events_created_idx ON ride_safety_events(created_at DESC);
CREATE INDEX IF NOT EXISTS courier_orders_status_created_idx ON courier_orders(status, created_at DESC);
CREATE INDEX IF NOT EXISTS courier_orders_driver_status_idx ON courier_orders(driver_id, status);
CREATE INDEX IF NOT EXISTS courier_offers_driver_status_idx ON courier_offers(driver_id, status);
CREATE INDEX IF NOT EXISTS courier_stops_order_idx ON courier_stops(order_id, stop_order);
CREATE INDEX IF NOT EXISTS city_to_city_trips_passenger_idx ON city_to_city_trips(passenger_id, created_at DESC);
CREATE INDEX IF NOT EXISTS city_to_city_trips_status_date_idx ON city_to_city_trips(status, travel_date);
CREATE INDEX IF NOT EXISTS city_to_city_offers_profile_idx ON city_to_city_offers(driver_profile_id, status);
CREATE INDEX IF NOT EXISTS driver_wallet_transactions_driver_created_idx ON driver_wallet_transactions(driver_id, created_at DESC);
CREATE INDEX IF NOT EXISTS app_feedback_created_idx ON app_feedback(created_at DESC);
CREATE INDEX IF NOT EXISTS admin_decision_audit_created_idx ON admin_decision_audit(decided_at DESC);

INSERT INTO ride_pricing(vehicle_type, minimum_fare, base_fare, per_km)
VALUES
  ('Bike', 80, 40, 11),
  ('Rickshaw', 120, 60, 16.50),
  ('Mini', 180, 100, 27.50),
  ('AC', 280, 140, 38.50),
  ('Premium', 400, 200, 55)
ON CONFLICT(vehicle_type) DO NOTHING;

INSERT INTO wallet_settings(id, commission_percent)
VALUES (1, 0)
ON CONFLICT(id) DO NOTHING;

INSERT INTO service_controls(service_key, enabled)
VALUES
  ('local_rides', true),
  ('courier', true),
  ('city_to_city', true),
  ('wallet', true),
  ('ride_pin', true)
ON CONFLICT(service_key) DO NOTHING;

COMMIT;
