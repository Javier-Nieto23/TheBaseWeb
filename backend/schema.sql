CREATE TABLE IF NOT EXISTS public.magic_inventory (
  id BIGSERIAL PRIMARY KEY,
  tcg VARCHAR(30) NOT NULL,
  external_id VARCHAR(100) NOT NULL,
  name VARCHAR(255) NOT NULL,
  card_name VARCHAR(255),
  set_code VARCHAR(20),
  expansion VARCHAR(20),
  set_name VARCHAR(255),
  collector_number VARCHAR(50),
  series VARCHAR(50),
  rarity VARCHAR(50),
  mana_cost VARCHAR(255),
  type_line TEXT,
  oracle_text TEXT,
  power VARCHAR(20),
  toughness VARCHAR(20),
  colors JSONB,
  color_identity JSONB,
  keywords JSONB,
  image_url TEXT,
  image_small_url TEXT,
  image_normal_url TEXT,
  image_large_url TEXT,
  scryfall_uri TEXT,
  released_at DATE,
  market_price DECIMAL(12,2),
  foil_price DECIMAL(12,2),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  quantity INTEGER NOT NULL DEFAULT 0,
  UNIQUE (tcg, external_id)
);

ALTER TABLE public.magic_inventory
ADD COLUMN IF NOT EXISTS quantity INTEGER NOT NULL DEFAULT 0;

ALTER TABLE public.magic_inventory
ADD COLUMN IF NOT EXISTS foil BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS public.magic_cards (
  id BIGSERIAL PRIMARY KEY,
  tcg VARCHAR(30) NOT NULL,
  external_id VARCHAR(100) NOT NULL,
  name VARCHAR(255) NOT NULL,
  card_name VARCHAR(255),
  set_code VARCHAR(20),
  expansion VARCHAR(20),
  set_name VARCHAR(255),
  collector_number VARCHAR(50),
  series VARCHAR(50),
  rarity VARCHAR(50),
  mana_cost VARCHAR(255),
  type_line TEXT,
  oracle_text TEXT,
  power VARCHAR(20),
  toughness VARCHAR(20),
  colors JSONB,
  color_identity JSONB,
  keywords JSONB,
  image_url TEXT,
  image_small_url TEXT,
  image_normal_url TEXT,
  image_large_url TEXT,
  scryfall_uri TEXT,
  released_at DATE,
  market_price DECIMAL(12,2),
  foil_price DECIMAL(12,2),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (tcg, external_id)
);

CREATE INDEX IF NOT EXISTS magic_cards_name_idx
  ON public.magic_cards (name);

CREATE TABLE IF NOT EXISTS public.magic_catalog_sync (
  name VARCHAR(100) PRIMARY KEY,
  last_synced_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS public.users (
  id SERIAL PRIMARY KEY,
  username VARCHAR(100) NOT NULL UNIQUE,
  password VARCHAR(255),
  full_name VARCHAR(150) NOT NULL,
  role VARCHAR(50) NOT NULL DEFAULT 'cliente',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  email VARCHAR(500),
  google_sub TEXT
);

ALTER TABLE public.users
  ALTER COLUMN password DROP NOT NULL,
  ALTER COLUMN role SET DEFAULT 'cliente',
  ADD COLUMN IF NOT EXISTS google_sub TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique_idx
  ON public.users (LOWER(BTRIM(email)))
  WHERE email IS NOT NULL AND BTRIM(email) <> '';

CREATE UNIQUE INDEX IF NOT EXISTS users_username_lower_unique_idx
  ON public.users (LOWER(BTRIM(username)));

CREATE UNIQUE INDEX IF NOT EXISTS users_google_sub_unique_idx
  ON public.users (google_sub)
  WHERE google_sub IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.auth_sessions (
  token_hash CHAR(64) PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS auth_sessions_expiry_idx
  ON public.auth_sessions (expires_at);

CREATE TABLE IF NOT EXISTS public.payment_orders (
  id UUID PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  preference_id TEXT,
  payment_id TEXT,
  status VARCHAR(32) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'expired', 'preference_failed', 'refund_required', 'refunded')),
  release_stock_after_refund BOOLEAN NOT NULL DEFAULT FALSE,
  currency VARCHAR(3) NOT NULL DEFAULT 'MXN',
  usd_mxn_rate NUMERIC(18, 6) NOT NULL,
  exchange_rate_date VARCHAR(20) NOT NULL,
  total_usd NUMERIC(12, 2) NOT NULL,
  total_mxn NUMERIC(12, 2) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS release_stock_after_refund BOOLEAN NOT NULL DEFAULT FALSE;

CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_preference_id_unique_idx
  ON public.payment_orders (preference_id)
  WHERE preference_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS payment_orders_payment_id_unique_idx
  ON public.payment_orders (payment_id)
  WHERE payment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS payment_orders_expiration_idx
  ON public.payment_orders (expires_at)
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS public.payment_order_items (
  id BIGSERIAL PRIMARY KEY,
  order_id UUID NOT NULL REFERENCES public.payment_orders(id) ON DELETE CASCADE,
  inventory_id BIGINT NOT NULL REFERENCES public.magic_inventory(id) ON DELETE RESTRICT,
  title VARCHAR(255) NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_usd NUMERIC(12, 2) NOT NULL,
  unit_price_mxn NUMERIC(12, 2) NOT NULL,
  foil BOOLEAN NOT NULL DEFAULT FALSE
);

ALTER TABLE public.payment_order_items
  ADD COLUMN IF NOT EXISTS foil BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS payment_order_items_order_idx
  ON public.payment_order_items (order_id);
