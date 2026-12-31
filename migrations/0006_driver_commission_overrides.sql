-- Per-driver commission override. NULL means use the global wallet_settings rate; 0 means commission-free.
ALTER TABLE public.drivers ADD COLUMN IF NOT EXISTS commission_percent_override numeric(5,2);
ALTER TABLE public.drivers ADD CONSTRAINT drivers_commission_percent_override_check CHECK (commission_percent_override IS NULL OR (commission_percent_override >= 0 AND commission_percent_override <= 30));
