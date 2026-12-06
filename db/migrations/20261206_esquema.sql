-- =====================================================================
-- Esquema completo de la base otoro_calls (producción, donde no se usa synchronize).
-- Fecha: 2026-12-06. Generado con TypeORM sobre una base vacía (las mismas entidades del código).
--
-- Tablas:
--   locations            sucursales (nombre, números de Telnyx, id de la sucursal en Staff Manager)
--   menu_items           menú por sucursal
--   menu_price_changes   histórico de precios (quién, cuándo, de cuánto a cuánto)
--   phone_orders         pedidos por teléfono (histórico completo: pendiente, recogido, no vino, cancelado)
--   print_jobs           tickets por imprimir y si ya se imprimieron
--   customers            clientes (blacklist / whitelist / contadores)
--   manager_contacts     gerentes a los que se transfiere (por sucursal o de todas)
--   device_sessions      tabletas con sesión (por QR o usuario), por sucursal
--   device_pairings      códigos QR por aprobar (duran 10 min)
--   device_users         usuarios para entrar a la tableta con usuario y contraseña
--
-- Orden: 1) este archivo, 2) 20261206_menu_otoro_precios.sql (carga el menú de la sucursal 1).
-- Correr con:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/20261206_esquema.sql
-- Es para una base NUEVA: si las tablas ya existen, falla sin cambiar nada (va en una transacción).
-- =====================================================================

BEGIN;

\restrict cFRnfQd4MJy1CGI96Mt7wacSBV0ZVNp7j7gMoIvvpZ9QYEaETgIzYTDyocyzg6G
CREATE TYPE menu_items_category_name_enum AS ENUM (
    'specials',
    'bowls',
    'sides_appetizers',
    'wings',
    'drinks',
    'sushi',
    'combos',
    'dinners',
    'bento'
);
CREATE TYPE menu_items_category_temperature_enum AS ENUM (
    'cold',
    'hot'
);
CREATE TYPE menu_items_status_enum AS ENUM (
    'active',
    'inactive'
);
CREATE TABLE customers (
    id integer NOT NULL,
    phone character varying(32) NOT NULL,
    name character varying(100) DEFAULT ''::character varying NOT NULL,
    list character varying(16) DEFAULT 'none'::character varying NOT NULL,
    list_reason character varying(200) DEFAULT ''::character varying NOT NULL,
    list_manual boolean DEFAULT false NOT NULL,
    list_updated_at timestamp with time zone,
    picked_up_count integer DEFAULT 0 NOT NULL,
    no_show_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE SEQUENCE customers_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE customers_id_seq OWNED BY customers.id;
CREATE TABLE device_pairings (
    id integer NOT NULL,
    code character varying(16) NOT NULL,
    poll_token_hash character varying(64) NOT NULL,
    name character varying(100) NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    approved_at timestamp with time zone,
    location_id integer,
    approved_by character varying(120) DEFAULT ''::character varying NOT NULL,
    consumed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE SEQUENCE device_pairings_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE device_pairings_id_seq OWNED BY device_pairings.id;
CREATE TABLE device_sessions (
    id integer NOT NULL,
    location_id integer NOT NULL,
    name character varying(100) NOT NULL,
    token_hash character varying(64) NOT NULL,
    created_via character varying(16) NOT NULL,
    created_by character varying(120) DEFAULT ''::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    last_seen_at timestamp with time zone,
    revoked_at timestamp with time zone
);
CREATE SEQUENCE device_sessions_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE device_sessions_id_seq OWNED BY device_sessions.id;
CREATE TABLE device_users (
    id integer NOT NULL,
    location_id integer NOT NULL,
    username character varying(60) NOT NULL,
    password_hash character varying(200) NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE SEQUENCE device_users_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE device_users_id_seq OWNED BY device_users.id;
CREATE TABLE locations (
    id integer NOT NULL,
    name character varying(120) NOT NULL,
    phone_numbers text[] DEFAULT '{}'::text[] NOT NULL,
    external_ref character varying(100),
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE SEQUENCE locations_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE locations_id_seq OWNED BY locations.id;
CREATE TABLE manager_contacts (
    id integer NOT NULL,
    location_id integer,
    name character varying(100) NOT NULL,
    phone character varying(16) NOT NULL,
    active boolean DEFAULT true NOT NULL,
    priority integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE SEQUENCE manager_contacts_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE manager_contacts_id_seq OWNED BY manager_contacts.id;
CREATE TABLE menu_items (
    id integer NOT NULL,
    location_id integer DEFAULT 1 NOT NULL,
    display_name character varying NOT NULL,
    price numeric(10,2) NOT NULL,
    description text,
    details text,
    category_name menu_items_category_name_enum NOT NULL,
    category_temperature menu_items_category_temperature_enum NOT NULL,
    extras text,
    status menu_items_status_enum DEFAULT 'active'::menu_items_status_enum NOT NULL
);
CREATE SEQUENCE menu_items_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE menu_items_id_seq OWNED BY menu_items.id;
CREATE TABLE menu_price_changes (
    id integer NOT NULL,
    location_id integer DEFAULT 1 NOT NULL,
    menu_item_id integer NOT NULL,
    item_name character varying(120) NOT NULL,
    old_price numeric(10,2),
    new_price numeric(10,2) NOT NULL,
    changed_by character varying(120) DEFAULT ''::character varying NOT NULL,
    changed_at timestamp with time zone DEFAULT now() NOT NULL
);
CREATE SEQUENCE menu_price_changes_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE menu_price_changes_id_seq OWNED BY menu_price_changes.id;
CREATE TABLE phone_orders (
    id integer NOT NULL,
    location_id integer DEFAULT 1 NOT NULL,
    call_id character varying(200) NOT NULL,
    customer_phone character varying(32) NOT NULL,
    customer_name character varying(100) NOT NULL,
    lines jsonb NOT NULL,
    total numeric(10,2) NOT NULL,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    closed_at timestamp with time zone
);
CREATE SEQUENCE phone_orders_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE phone_orders_id_seq OWNED BY phone_orders.id;
CREATE TABLE print_jobs (
    id integer NOT NULL,
    location_id integer DEFAULT 1 NOT NULL,
    order_id integer NOT NULL,
    kind character varying(16) DEFAULT 'order'::character varying NOT NULL,
    text text NOT NULL,
    status character varying(16) DEFAULT 'pending'::character varying NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    last_error character varying(500) DEFAULT ''::character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    printed_at timestamp with time zone
);
CREATE SEQUENCE print_jobs_id_seq
    AS integer
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;
ALTER SEQUENCE print_jobs_id_seq OWNED BY print_jobs.id;
ALTER TABLE ONLY customers ALTER COLUMN id SET DEFAULT nextval('customers_id_seq'::regclass);
ALTER TABLE ONLY device_pairings ALTER COLUMN id SET DEFAULT nextval('device_pairings_id_seq'::regclass);
ALTER TABLE ONLY device_sessions ALTER COLUMN id SET DEFAULT nextval('device_sessions_id_seq'::regclass);
ALTER TABLE ONLY device_users ALTER COLUMN id SET DEFAULT nextval('device_users_id_seq'::regclass);
ALTER TABLE ONLY locations ALTER COLUMN id SET DEFAULT nextval('locations_id_seq'::regclass);
ALTER TABLE ONLY manager_contacts ALTER COLUMN id SET DEFAULT nextval('manager_contacts_id_seq'::regclass);
ALTER TABLE ONLY menu_items ALTER COLUMN id SET DEFAULT nextval('menu_items_id_seq'::regclass);
ALTER TABLE ONLY menu_price_changes ALTER COLUMN id SET DEFAULT nextval('menu_price_changes_id_seq'::regclass);
ALTER TABLE ONLY phone_orders ALTER COLUMN id SET DEFAULT nextval('phone_orders_id_seq'::regclass);
ALTER TABLE ONLY print_jobs ALTER COLUMN id SET DEFAULT nextval('print_jobs_id_seq'::regclass);
ALTER TABLE ONLY manager_contacts
    ADD CONSTRAINT "PK_08d03496d5cc29c4115c0bafa3a" PRIMARY KEY (id);
ALTER TABLE ONLY customers
    ADD CONSTRAINT "PK_133ec679a801fab5e070f73d3ea" PRIMARY KEY (id);
ALTER TABLE ONLY device_users
    ADD CONSTRAINT "PK_3ec129780f88ec067baa3a8f366" PRIMARY KEY (id);
ALTER TABLE ONLY menu_items
    ADD CONSTRAINT "PK_57e6188f929e5dc6919168620c8" PRIMARY KEY (id);
ALTER TABLE ONLY phone_orders
    ADD CONSTRAINT "PK_78a3597d5262caded598ae7bfc3" PRIMARY KEY (id);
ALTER TABLE ONLY locations
    ADD CONSTRAINT "PK_7cc1c9e3853b94816c094825e74" PRIMARY KEY (id);
ALTER TABLE ONLY device_sessions
    ADD CONSTRAINT "PK_94d0c25305680904fc03285a38e" PRIMARY KEY (id);
ALTER TABLE ONLY device_pairings
    ADD CONSTRAINT "PK_986f9e2c9c9e8eb4a77846b6be1" PRIMARY KEY (id);
ALTER TABLE ONLY print_jobs
    ADD CONSTRAINT "PK_a581cb9acbf52d919f86445434e" PRIMARY KEY (id);
ALTER TABLE ONLY menu_price_changes
    ADD CONSTRAINT "PK_b52d7328a0d6b83100e8cd4ddc2" PRIMARY KEY (id);
ALTER TABLE ONLY manager_contacts
    ADD CONSTRAINT "UQ_4792804c267b13bd070cf2d033f" UNIQUE (phone);
ALTER TABLE ONLY customers
    ADD CONSTRAINT "UQ_88acd889fbe17d0e16cc4bc9174" UNIQUE (phone);
CREATE INDEX "IDX_0f875c0c7c5e0546284cc3aac3" ON phone_orders USING btree (customer_phone, created_at);
CREATE UNIQUE INDEX "IDX_12190adebc8fbd04e1d77de339" ON device_users USING btree (username);
CREATE UNIQUE INDEX "IDX_60c48d38973c2e36de0d3241bc" ON device_sessions USING btree (token_hash);
CREATE INDEX "IDX_6f2d27e5f47eec3cbe595214ac" ON phone_orders USING btree (location_id, status, created_at);
CREATE UNIQUE INDEX "IDX_743d136a1c1c31958102440b35" ON device_pairings USING btree (code);
CREATE INDEX "IDX_7adfcd1ce04944ac3c8fc533dc" ON phone_orders USING btree (status, created_at);
CREATE UNIQUE INDEX "IDX_8373371a736820082f93b1b0cd" ON menu_items USING btree (location_id, display_name);
CREATE INDEX "IDX_87ca6e3b9fed1ca8f046fd7d68" ON menu_price_changes USING btree (location_id, changed_at);
CREATE INDEX "IDX_9a36079ab5ebc13be39045a95d" ON menu_items USING btree (location_id, status, category_name);
CREATE INDEX "IDX_b85497d92a8a39e7604c9512d0" ON menu_price_changes USING btree (menu_item_id, changed_at);
CREATE UNIQUE INDEX "IDX_e50316d6b6c68a7b4eee58caa4" ON locations USING btree (external_ref) WHERE (external_ref IS NOT NULL);
CREATE INDEX "IDX_e569cd3ed8752526d7c0ec8c4b" ON print_jobs USING btree (location_id, status, created_at);
\unrestrict cFRnfQd4MJy1CGI96Mt7wacSBV0ZVNp7j7gMoIvvpZ9QYEaETgIzYTDyocyzg6G

-- Sucursal principal: todo lo que no diga otra cosa (menú de ejemplo, datos viejos) es de la 1.
INSERT INTO locations (id, name) VALUES (1, 'Otoro Hibachi Hoover');
SELECT setval(pg_get_serial_sequence('locations', 'id'), 1);

COMMIT;
