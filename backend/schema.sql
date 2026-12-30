CREATE TABLE IF NOT EXISTS public.magic_inventory (
  id BIGSERIAL PRIMARY KEY,
  tcg VARCHAR(30) NOT NULL,
  external_id VARCHAR(100) NOT NULL,
  name VARCHAR(255) NOT NULL,
  card_name VARCHAR(255),
  barcode VARCHAR(100),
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
ADD COLUMN IF NOT EXISTS barcode VARCHAR(100);

ALTER TABLE public.magic_inventory
ADD COLUMN IF NOT EXISTS foil BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.magic_inventory
  DROP CONSTRAINT IF EXISTS magic_inventory_tcg_external_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS magic_inventory_tcg_external_id_foil_idx
  ON public.magic_inventory (tcg, external_id, foil);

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

UPDATE public.magic_inventory AS inventory
SET market_price = catalog.market_price,
    foil_price = catalog.foil_price
FROM public.magic_cards AS catalog
WHERE inventory.tcg = catalog.tcg
  AND inventory.external_id = catalog.external_id
  AND (
    inventory.market_price IS DISTINCT FROM catalog.market_price
    OR inventory.foil_price IS DISTINCT FROM catalog.foil_price
  );

CREATE TABLE IF NOT EXISTS public.magic_catalog_sync (
  name VARCHAR(100) PRIMARY KEY,
  last_synced_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS public.pokemon_cards (
  id BIGSERIAL PRIMARY KEY,
  game VARCHAR(30) NOT NULL,
  uuid VARCHAR(100) NOT NULL,
  card_id VARCHAR(255),
  name VARCHAR(255) NOT NULL,
  set_id VARCHAR(255),
  set_name VARCHAR(255),
  number VARCHAR(100),
  tcgplayer_id VARCHAR(100),
  image_url TEXT,
  mtgjson_id VARCHAR(100),
  scryfall_id VARCHAR(100),
  rarity VARCHAR(50),
  details TEXT,
  variants JSONB NOT NULL DEFAULT '[]'::jsonb,
  market_price DECIMAL(12,2),
  foil_price DECIMAL(12,2),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS public.pokemon_inventory (
  id BIGSERIAL PRIMARY KEY,
  game VARCHAR(30) NOT NULL,
  uuid VARCHAR(100) NOT NULL,
  card_id VARCHAR(255),
  name VARCHAR(255) NOT NULL,
  set_id VARCHAR(255),
  set_name VARCHAR(255),
  number VARCHAR(100),
  tcgplayer_id VARCHAR(100),
  image_url TEXT,
  mtgjson_id VARCHAR(100),
  scryfall_id VARCHAR(100),
  rarity VARCHAR(50),
  details TEXT,
  variants JSONB NOT NULL DEFAULT '[]'::jsonb,
  market_price DECIMAL(12,2),
  foil_price DECIMAL(12,2),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  quantity INTEGER NOT NULL DEFAULT 0,
  foil BOOLEAN NOT NULL DEFAULT FALSE,
  barcode VARCHAR(100)
);

ALTER TABLE public.pokemon_inventory
ADD COLUMN IF NOT EXISTS barcode VARCHAR(100);

ALTER TABLE public.pokemon_cards
  ADD COLUMN IF NOT EXISTS game VARCHAR(30),
  ADD COLUMN IF NOT EXISTS uuid VARCHAR(100),
  ADD COLUMN IF NOT EXISTS card_id VARCHAR(255),
  ADD COLUMN IF NOT EXISTS set_id VARCHAR(255),
  ADD COLUMN IF NOT EXISTS number VARCHAR(100),
  ADD COLUMN IF NOT EXISTS tcgplayer_id VARCHAR(100),
  ADD COLUMN IF NOT EXISTS image_url TEXT,
  ADD COLUMN IF NOT EXISTS mtgjson_id VARCHAR(100),
  ADD COLUMN IF NOT EXISTS scryfall_id VARCHAR(100),
  ADD COLUMN IF NOT EXISTS details TEXT,
  ADD COLUMN IF NOT EXISTS variants JSONB;

ALTER TABLE public.pokemon_inventory
  ADD COLUMN IF NOT EXISTS game VARCHAR(30),
  ADD COLUMN IF NOT EXISTS uuid VARCHAR(100),
  ADD COLUMN IF NOT EXISTS card_id VARCHAR(255),
  ADD COLUMN IF NOT EXISTS set_id VARCHAR(255),
  ADD COLUMN IF NOT EXISTS number VARCHAR(100),
  ADD COLUMN IF NOT EXISTS tcgplayer_id VARCHAR(100),
  ADD COLUMN IF NOT EXISTS image_url TEXT,
  ADD COLUMN IF NOT EXISTS mtgjson_id VARCHAR(100),
  ADD COLUMN IF NOT EXISTS scryfall_id VARCHAR(100),
  ADD COLUMN IF NOT EXISTS details TEXT,
  ADD COLUMN IF NOT EXISTS variants JSONB,
  ADD COLUMN IF NOT EXISTS foil BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'pokemon_cards'
      AND column_name = 'external_id'
  ) THEN
    EXECUTE $migration$
      UPDATE public.pokemon_cards
      SET game = COALESCE(NULLIF(card_data->>'game', ''), NULLIF(tcg, ''), game, 'Pokemon'),
          uuid = COALESCE(NULLIF(card_data->>'uuid', ''), NULLIF(external_id, ''), uuid),
          card_id = COALESCE(NULLIF(card_data->>'id', ''), card_id),
          set_id = COALESCE(NULLIF(card_data->>'set', ''), NULLIF(set_code, ''), set_id),
          set_name = COALESCE(NULLIF(card_data->>'set_name', ''), set_name),
          number = COALESCE(NULLIF(card_data->>'number', ''), NULLIF(collector_number, ''), number),
          tcgplayer_id = COALESCE(NULLIF(card_data->>'tcgplayerId', ''), tcgplayer_id),
          mtgjson_id = COALESCE(NULLIF(card_data->>'mtgjsonId', ''), mtgjson_id),
          scryfall_id = COALESCE(NULLIF(card_data->>'scryfallId', ''), scryfall_id),
          rarity = COALESCE(NULLIF(card_data->>'rarity', ''), rarity),
          details = COALESCE(card_data->>'details', details),
          variants = CASE
            WHEN jsonb_typeof(card_data->'variants') = 'array' THEN card_data->'variants'
            ELSE COALESCE(variants, '[]'::jsonb)
          END
    $migration$;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'pokemon_inventory'
      AND column_name = 'external_id'
  ) THEN
    EXECUTE $migration$
      UPDATE public.pokemon_inventory
      SET game = COALESCE(NULLIF(card_data->>'game', ''), NULLIF(tcg, ''), game, 'Pokemon'),
          uuid = COALESCE(NULLIF(card_data->>'uuid', ''), NULLIF(external_id, ''), uuid),
          card_id = COALESCE(NULLIF(card_data->>'id', ''), card_id),
          set_id = COALESCE(NULLIF(card_data->>'set', ''), NULLIF(set_code, ''), set_id),
          set_name = COALESCE(NULLIF(card_data->>'set_name', ''), set_name),
          number = COALESCE(NULLIF(card_data->>'number', ''), NULLIF(collector_number, ''), number),
          tcgplayer_id = COALESCE(NULLIF(card_data->>'tcgplayerId', ''), tcgplayer_id),
          mtgjson_id = COALESCE(NULLIF(card_data->>'mtgjsonId', ''), mtgjson_id),
          scryfall_id = COALESCE(NULLIF(card_data->>'scryfallId', ''), scryfall_id),
          rarity = COALESCE(NULLIF(card_data->>'rarity', ''), rarity),
          details = COALESCE(card_data->>'details', details),
          variants = CASE
            WHEN jsonb_typeof(card_data->'variants') = 'array' THEN card_data->'variants'
            ELSE COALESCE(variants, '[]'::jsonb)
          END
    $migration$;
  END IF;
END;
$$;

ALTER TABLE public.pokemon_inventory
  DROP CONSTRAINT IF EXISTS pokemon_inventory_tcg_external_id_fkey;

ALTER TABLE public.pokemon_cards
  DROP CONSTRAINT IF EXISTS pokemon_cards_tcg_external_id_key;

ALTER TABLE public.pokemon_inventory
  DROP CONSTRAINT IF EXISTS pokemon_inventory_tcg_external_id_key;

ALTER TABLE public.pokemon_cards
  ALTER COLUMN game SET NOT NULL,
  ALTER COLUMN uuid SET NOT NULL,
  ALTER COLUMN variants SET DEFAULT '[]'::jsonb,
  ALTER COLUMN variants SET NOT NULL;

ALTER TABLE public.pokemon_inventory
  ALTER COLUMN game SET NOT NULL,
  ALTER COLUMN uuid SET NOT NULL,
  ALTER COLUMN variants SET DEFAULT '[]'::jsonb,
  ALTER COLUMN variants SET NOT NULL;

ALTER TABLE public.pokemon_cards
  DROP COLUMN IF EXISTS tcg,
  DROP COLUMN IF EXISTS external_id,
  DROP COLUMN IF EXISTS card_name,
  DROP COLUMN IF EXISTS set_code,
  DROP COLUMN IF EXISTS expansion,
  DROP COLUMN IF EXISTS collector_number,
  DROP COLUMN IF EXISTS series,
  DROP COLUMN IF EXISTS mana_cost,
  DROP COLUMN IF EXISTS type_line,
  DROP COLUMN IF EXISTS oracle_text,
  DROP COLUMN IF EXISTS power,
  DROP COLUMN IF EXISTS toughness,
  DROP COLUMN IF EXISTS colors,
  DROP COLUMN IF EXISTS color_identity,
  DROP COLUMN IF EXISTS keywords,
  DROP COLUMN IF EXISTS image_small_url,
  DROP COLUMN IF EXISTS image_normal_url,
  DROP COLUMN IF EXISTS image_large_url,
  DROP COLUMN IF EXISTS scryfall_uri,
  DROP COLUMN IF EXISTS released_at,
  DROP COLUMN IF EXISTS card_data;

ALTER TABLE public.pokemon_inventory
  DROP COLUMN IF EXISTS tcg,
  DROP COLUMN IF EXISTS external_id,
  DROP COLUMN IF EXISTS card_name,
  DROP COLUMN IF EXISTS set_code,
  DROP COLUMN IF EXISTS expansion,
  DROP COLUMN IF EXISTS collector_number,
  DROP COLUMN IF EXISTS series,
  DROP COLUMN IF EXISTS mana_cost,
  DROP COLUMN IF EXISTS type_line,
  DROP COLUMN IF EXISTS oracle_text,
  DROP COLUMN IF EXISTS power,
  DROP COLUMN IF EXISTS toughness,
  DROP COLUMN IF EXISTS colors,
  DROP COLUMN IF EXISTS color_identity,
  DROP COLUMN IF EXISTS keywords,
  DROP COLUMN IF EXISTS image_small_url,
  DROP COLUMN IF EXISTS image_normal_url,
  DROP COLUMN IF EXISTS image_large_url,
  DROP COLUMN IF EXISTS scryfall_uri,
  DROP COLUMN IF EXISTS released_at,
  DROP COLUMN IF EXISTS card_data;

CREATE UNIQUE INDEX IF NOT EXISTS pokemon_cards_game_uuid_idx
  ON public.pokemon_cards (game, uuid);

DROP INDEX IF EXISTS public.pokemon_inventory_game_uuid_idx;

CREATE UNIQUE INDEX IF NOT EXISTS pokemon_inventory_game_uuid_foil_idx
  ON public.pokemon_inventory (game, uuid, foil);

UPDATE public.pokemon_inventory AS inventory
SET market_price = catalog.market_price,
    foil_price = catalog.foil_price
FROM public.pokemon_cards AS catalog
WHERE inventory.game = catalog.game
  AND inventory.uuid = catalog.uuid
  AND (
    inventory.market_price IS DISTINCT FROM catalog.market_price
    OR inventory.foil_price IS DISTINCT FROM catalog.foil_price
  );

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'pokemon_inventory_game_uuid_fkey'
      AND conrelid = 'public.pokemon_inventory'::regclass
  ) THEN
    ALTER TABLE public.pokemon_inventory
      ADD CONSTRAINT pokemon_inventory_game_uuid_fkey
      FOREIGN KEY (game, uuid)
      REFERENCES public.pokemon_cards (game, uuid)
      ON DELETE RESTRICT;
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS pokemon_cards_name_idx
  ON public.pokemon_cards (name);

CREATE INDEX IF NOT EXISTS pokemon_inventory_name_idx
  ON public.pokemon_inventory (name);

CREATE TABLE IF NOT EXISTS public.pokemon_catalog_sync (
  name VARCHAR(100) PRIMARY KEY,
  last_synced_at TIMESTAMPTZ,
  last_attempt_at TIMESTAMPTZ,
  card_count INTEGER NOT NULL DEFAULT 0,
  page_count INTEGER NOT NULL DEFAULT 0,
  sync_mode VARCHAR(16) NOT NULL DEFAULT 'initial',
  next_offset INTEGER NOT NULL DEFAULT 0,
  sync_total INTEGER,
  sync_updated_after BIGINT,
  sync_updated_since TIMESTAMPTZ,
  sync_cycle_started_at TIMESTAMPTZ
);

ALTER TABLE public.pokemon_catalog_sync
  ALTER COLUMN last_synced_at DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS last_attempt_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sync_mode VARCHAR(16) NOT NULL DEFAULT 'initial',
  ADD COLUMN IF NOT EXISTS next_offset INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sync_total INTEGER,
  ADD COLUMN IF NOT EXISTS sync_updated_after BIGINT,
  ADD COLUMN IF NOT EXISTS sync_updated_since TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS sync_cycle_started_at TIMESTAMPTZ;

UPDATE public.pokemon_catalog_sync
SET sync_mode = 'incremental'
WHERE last_synced_at IS NOT NULL
  AND sync_mode = 'initial'
  AND next_offset = 0
  AND sync_total IS NULL;

CREATE TABLE IF NOT EXISTS public.tcg_sealed_catalog (
  id BIGSERIAL PRIMARY KEY,
  tcg VARCHAR(120) NOT NULL,
  tcg_name VARCHAR(150) NOT NULL,
  external_product_id BIGINT,
  group_id BIGINT,
  category_id INTEGER,
  group_name VARCHAR(255),
  name VARCHAR(255) NOT NULL,
  set_name VARCHAR(255),
  product_type VARCHAR(80) NOT NULL,
  description TEXT,
  image_url TEXT,
  product_url TEXT,
  market_price_usd NUMERIC(12, 2),
  source_updated_at TIMESTAMPTZ,
  source_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (id, tcg)
);

ALTER TABLE public.tcg_sealed_catalog
  ADD COLUMN IF NOT EXISTS external_product_id BIGINT,
  ADD COLUMN IF NOT EXISTS group_id BIGINT,
  ADD COLUMN IF NOT EXISTS category_id INTEGER,
  ADD COLUMN IF NOT EXISTS group_name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS product_url TEXT,
  ADD COLUMN IF NOT EXISTS market_price_usd NUMERIC(12, 2),
  ADD COLUMN IF NOT EXISTS source_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS source_active BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS tcg_sealed_catalog_search_idx
  ON public.tcg_sealed_catalog (name);

CREATE UNIQUE INDEX IF NOT EXISTS tcg_sealed_catalog_external_product_idx
  ON public.tcg_sealed_catalog (tcg, external_product_id)
  WHERE external_product_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.tcg_catalog_sync (
  category_id VARCHAR(20) PRIMARY KEY,
  last_synced_at TIMESTAMPTZ NOT NULL,
  product_count INTEGER NOT NULL,
  group_count INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS public.tcg_sealed_inventory (
  id BIGSERIAL PRIMARY KEY,
  catalog_id BIGINT NOT NULL,
  tcg VARCHAR(120) NOT NULL,
  price_mxn NUMERIC(12, 2) NOT NULL CHECK (price_mxn > 0),
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  barcode VARCHAR(100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (catalog_id),
  FOREIGN KEY (catalog_id, tcg)
    REFERENCES public.tcg_sealed_catalog (id, tcg)
    ON UPDATE CASCADE
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS tcg_sealed_inventory_available_idx
  ON public.tcg_sealed_inventory (active, id);

ALTER TABLE public.tcg_sealed_inventory
  ADD COLUMN IF NOT EXISTS barcode VARCHAR(100);

CREATE TABLE IF NOT EXISTS public.accessories_inventory (
  id BIGSERIAL PRIMARY KEY,
  sku VARCHAR(80) NOT NULL UNIQUE,
  name VARCHAR(255) NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  barcode VARCHAR(100),
  price_mxn NUMERIC(12, 2) NOT NULL CHECK (price_mxn > 0),
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE public.accessories_inventory
  ADD COLUMN IF NOT EXISTS barcode VARCHAR(100);

CREATE INDEX IF NOT EXISTS accessories_inventory_name_idx
  ON public.accessories_inventory (name);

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
  usd_mxn_rate NUMERIC(18, 6),
  exchange_rate_date VARCHAR(20),
  total_usd NUMERIC(12, 2),
  total_mxn NUMERIC(12, 2) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS release_stock_after_refund BOOLEAN NOT NULL DEFAULT FALSE,
  ALTER COLUMN usd_mxn_rate DROP NOT NULL,
  ALTER COLUMN exchange_rate_date DROP NOT NULL,
  ALTER COLUMN total_usd DROP NOT NULL;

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
  inventory_id BIGINT REFERENCES public.magic_inventory(id) ON DELETE RESTRICT,
  pokemon_inventory_id BIGINT REFERENCES public.pokemon_inventory(id) ON DELETE RESTRICT,
  sealed_inventory_id BIGINT REFERENCES public.tcg_sealed_inventory(id) ON DELETE RESTRICT,
  accessory_inventory_id BIGINT REFERENCES public.accessories_inventory(id) ON DELETE RESTRICT,
  inventory_type VARCHAR(16) NOT NULL DEFAULT 'card',
  title VARCHAR(255) NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_usd NUMERIC(12, 2),
  unit_price_mxn NUMERIC(12, 2) NOT NULL,
  foil BOOLEAN NOT NULL DEFAULT FALSE
);

ALTER TABLE public.payment_order_items
  ALTER COLUMN inventory_id DROP NOT NULL,
  ALTER COLUMN unit_price_usd DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS pokemon_inventory_id BIGINT
    REFERENCES public.pokemon_inventory(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS sealed_inventory_id BIGINT
    REFERENCES public.tcg_sealed_inventory(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS accessory_inventory_id BIGINT
    REFERENCES public.accessories_inventory(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS inventory_type VARCHAR(16) NOT NULL DEFAULT 'card';

ALTER TABLE public.payment_order_items
  ADD COLUMN IF NOT EXISTS foil BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.payment_order_items
  DROP CONSTRAINT IF EXISTS payment_order_items_inventory_type_check,
  DROP CONSTRAINT IF EXISTS payment_order_items_inventory_check;

ALTER TABLE public.payment_order_items
  ADD CONSTRAINT payment_order_items_inventory_type_check
    CHECK (inventory_type IN ('card', 'pokemon', 'sealed', 'accessory')),
  ADD CONSTRAINT payment_order_items_inventory_check CHECK (
    (inventory_type = 'card'
      AND inventory_id IS NOT NULL
      AND pokemon_inventory_id IS NULL
      AND sealed_inventory_id IS NULL
      AND accessory_inventory_id IS NULL)
    OR
    (inventory_type = 'pokemon'
      AND inventory_id IS NULL
      AND pokemon_inventory_id IS NOT NULL
      AND sealed_inventory_id IS NULL
      AND accessory_inventory_id IS NULL)
    OR
    (inventory_type = 'sealed'
      AND inventory_id IS NULL
      AND pokemon_inventory_id IS NULL
      AND sealed_inventory_id IS NOT NULL
      AND accessory_inventory_id IS NULL)
    OR
    (inventory_type = 'accessory'
      AND inventory_id IS NULL
      AND pokemon_inventory_id IS NULL
      AND sealed_inventory_id IS NULL
      AND accessory_inventory_id IS NOT NULL)
  );

CREATE INDEX IF NOT EXISTS payment_order_items_order_idx
  ON public.payment_order_items (order_id);

CREATE INDEX IF NOT EXISTS payment_order_items_sealed_inventory_idx
  ON public.payment_order_items (sealed_inventory_id)
  WHERE sealed_inventory_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS payment_order_items_pokemon_inventory_idx
  ON public.payment_order_items (pokemon_inventory_id)
  WHERE pokemon_inventory_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS payment_order_items_accessory_inventory_idx
  ON public.payment_order_items (accessory_inventory_id)
  WHERE accessory_inventory_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.cash_register_sessions (
  id UUID PRIMARY KEY,
  cashier_user_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  status VARCHAR(12) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opening_mxn NUMERIC(12, 2) NOT NULL DEFAULT 300 CHECK (opening_mxn = 300),
  opening_usd NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (opening_usd = 0),
  balance_mxn NUMERIC(12, 2) NOT NULL DEFAULT 300 CHECK (balance_mxn >= 0),
  balance_usd NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (balance_usd >= 0),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  closed_at TIMESTAMPTZ,
  closing_expected_mxn NUMERIC(12, 2),
  closing_expected_usd NUMERIC(12, 2),
  closing_counted_mxn NUMERIC(12, 2),
  closing_counted_usd NUMERIC(12, 2),
  closing_difference_mxn NUMERIC(12, 2),
  closing_difference_usd NUMERIC(12, 2),
  CHECK (
    (status = 'open' AND closed_at IS NULL)
    OR
    (status = 'closed' AND closed_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS cash_register_one_open_per_cashier_idx
  ON public.cash_register_sessions (cashier_user_id)
  WHERE status = 'open';

CREATE TABLE IF NOT EXISTS public.pos_sales (
  id UUID PRIMARY KEY,
  ticket_number BIGSERIAL UNIQUE NOT NULL,
  register_id UUID NOT NULL REFERENCES public.cash_register_sessions(id) ON DELETE RESTRICT,
  cashier_user_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  total_mxn NUMERIC(12, 2) NOT NULL CHECK (total_mxn > 0),
  change_mxn NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (change_mxn >= 0),
  exchange_rate NUMERIC(18, 6),
  exchange_rate_source VARCHAR(12) CHECK (exchange_rate_source IN ('banxico', 'manual')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS pos_sales_register_created_idx
  ON public.pos_sales (register_id, created_at);

CREATE TABLE IF NOT EXISTS public.pos_sale_items (
  id BIGSERIAL PRIMARY KEY,
  sale_id UUID NOT NULL REFERENCES public.pos_sales(id) ON DELETE CASCADE,
  inventory_type VARCHAR(16) NOT NULL
    CHECK (inventory_type IN ('card', 'pokemon', 'sealed', 'accessory')),
  inventory_id BIGINT REFERENCES public.magic_inventory(id) ON DELETE RESTRICT,
  pokemon_inventory_id BIGINT REFERENCES public.pokemon_inventory(id) ON DELETE RESTRICT,
  sealed_inventory_id BIGINT REFERENCES public.tcg_sealed_inventory(id) ON DELETE RESTRICT,
  accessory_inventory_id BIGINT REFERENCES public.accessories_inventory(id) ON DELETE RESTRICT,
  title VARCHAR(255) NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price_usd NUMERIC(12, 2),
  unit_price_mxn NUMERIC(12, 2) NOT NULL CHECK (unit_price_mxn > 0),
  foil BOOLEAN NOT NULL DEFAULT FALSE,
  CHECK (
    (inventory_type = 'card'
      AND inventory_id IS NOT NULL
      AND pokemon_inventory_id IS NULL
      AND sealed_inventory_id IS NULL
      AND accessory_inventory_id IS NULL)
    OR
    (inventory_type = 'pokemon'
      AND inventory_id IS NULL
      AND pokemon_inventory_id IS NOT NULL
      AND sealed_inventory_id IS NULL
      AND accessory_inventory_id IS NULL)
    OR
    (inventory_type = 'sealed'
      AND inventory_id IS NULL
      AND pokemon_inventory_id IS NULL
      AND sealed_inventory_id IS NOT NULL
      AND accessory_inventory_id IS NULL)
    OR
    (inventory_type = 'accessory'
      AND inventory_id IS NULL
      AND pokemon_inventory_id IS NULL
      AND sealed_inventory_id IS NULL
      AND accessory_inventory_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS pos_sale_items_sale_idx
  ON public.pos_sale_items (sale_id);

CREATE TABLE IF NOT EXISTS public.pos_sale_payments (
  id BIGSERIAL PRIMARY KEY,
  sale_id UUID NOT NULL REFERENCES public.pos_sales(id) ON DELETE CASCADE,
  method VARCHAR(12) NOT NULL
    CHECK (method IN ('cash_mxn', 'cash_usd', 'card', 'transfer')),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  amount_mxn NUMERIC(12, 2) NOT NULL CHECK (amount_mxn > 0),
  exchange_rate NUMERIC(18, 6),
  card_last_four VARCHAR(4) CHECK (card_last_four IS NULL OR card_last_four ~ '^[0-9]{4}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE public.pos_sale_payments
  ADD COLUMN IF NOT EXISTS card_last_four VARCHAR(4);

ALTER TABLE public.pos_sale_payments
  DROP CONSTRAINT IF EXISTS pos_sale_payments_card_last_four_check,
  ADD CONSTRAINT pos_sale_payments_card_last_four_check
    CHECK (card_last_four IS NULL OR card_last_four ~ '^[0-9]{4}$');

CREATE INDEX IF NOT EXISTS pos_sale_payments_sale_idx
  ON public.pos_sale_payments (sale_id);

CREATE TABLE IF NOT EXISTS public.cash_register_movements (
  id BIGSERIAL PRIMARY KEY,
  register_id UUID NOT NULL REFERENCES public.cash_register_sessions(id) ON DELETE RESTRICT,
  cashier_user_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  sale_id UUID REFERENCES public.pos_sales(id) ON DELETE RESTRICT,
  movement_type VARCHAR(20) NOT NULL
    CHECK (movement_type IN (
      'opening', 'cash_mxn_in', 'cash_usd_in', 'change_mxn_out',
      'withdrawal_mxn', 'withdrawal_usd'
    )),
  currency VARCHAR(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount <> 0),
  balance_after NUMERIC(12, 2) NOT NULL CHECK (balance_after >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS cash_register_movements_register_idx
  ON public.cash_register_movements (register_id, created_at);
