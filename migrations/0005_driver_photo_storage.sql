-- Store uploaded driver and vehicle photos in the Development database.
ALTER TABLE public.files ADD COLUMN IF NOT EXISTS data bytea;
