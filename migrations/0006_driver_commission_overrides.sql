-- Per-driver commission override. NULL means use the global wallet_settings rate; 0 means commission-free.
ALTER TABLE public.drivers ADD COLUMN IF NOT EXISTS commission_percent_override numeric(5,2);
ALTER TABLE public.drivers ADD CONSTRAINT drivers_commission_percent_override_check CHECK (commission_percent_override IS NULL OR (commission_percent_override >= 0 AND commission_percent_override <= 30));

-- Global commission controls shown in the Admin Portal.
ALTER TABLE public.wallet_settings ADD COLUMN IF NOT EXISTS minimum_wallet_balance numeric(12,2) NOT NULL DEFAULT 0;
