-- Objednávky dárkových poukazů přes web.
-- Spusťte celý soubor v Supabase SQL Editoru, až po supabase-guestbook.sql
-- (seznam správců) a supabase-services.sql (ceník). Opakované spuštění
-- nic nesmaže, jen aktualizuje funkce a pravidla.
--
-- Jak to funguje:
--   1. Návštěvník na stránce poukaz.html sestaví poukaz: motiv, částku,
--      služby z ceníku (i víc najednou), věnování, digitální nebo tištěnou
--      podobu a způsob platby. Formulář zavolá funkci voucher_order_create.
--      Cenu spočítá znovu databáze z ceníku, prohlížeči se nevěří.
--   2. Objednávka se objeví v administraci (záložka Poukazy). Tam se poukaz
--      zkontroluje, schválí a stáhne jako obrázek.
--   3. Na novou objednávku upozorní e-mail přes Resend. Používá stejné údaje
--      ve Vault jako upozornění na vzkazy (supabase-guestbook-notify.sql).
--      Jinou adresu pro objednávky jde nastavit zvlášť:
--
--        select vault.create_secret('vas@email.cz', 'voucher_notify_to');
--
--      Bez klíče Resend se objednávky jen uloží, e-mail nepřijde.
--
-- Motivy poukazů, číslo účtu pro QR platbu, nabízené částky a platnost
-- poukazu se nastavují v administraci. Objednávky se přijímají, až když je
-- v nastavení zapnete a aspoň jeden motiv je vybraný k objednání.

-- ============================================
-- POMOCNÉ FUNKCE
-- ============================================

-- Částka pro e-maily a hlášky: 1500 -> "1 500 Kč".
create or replace function public.voucher_format_czk(p_amount integer)
returns text
language sql
immutable
set search_path = ''
as $$
  select replace(to_char(p_amount, 'FM999,999,999'), ',', ' ') || ' Kč';
$$;

-- Název služby na poukazu. Masáže z kategorií Klasické a Sportovní mají
-- v ceníku jen část těla ("Záda a šíje"), na poukaze proto dostanou druh.
create or replace function public.voucher_service_label(p_category text, p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_category
    when 'klasicke' then 'Klasická masáž – ' || lower(left(p_name, 1)) || substr(p_name, 2)
    when 'sportovni' then 'Sportovní masáž – ' || lower(left(p_name, 1)) || substr(p_name, 2)
    else p_name
  end;
$$;

-- Kód poukazu ve tvaru AM-K7P2-9XQD. Bez znaků, které jdou splést (0/O, 1/I).
-- Náhoda se bere z gen_random_uuid() - jen z bajtů, které ve UUID nenesou
-- verzi a variantu.
create or replace function public.voucher_new_code()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_positions constant int[] := array[0, 1, 2, 3, 4, 5, 10, 11];
  v_bytes bytea;
  v_code text;
begin
  loop
    v_bytes := decode(replace(gen_random_uuid()::text, '-', ''), 'hex');
    v_code := 'AM-';
    for i in 1..8 loop
      v_code := v_code || substr(v_alphabet, get_byte(v_bytes, v_positions[i]) % 32 + 1, 1);
      if i = 4 then
        v_code := v_code || '-';
      end if;
    end loop;
    exit when not exists (select 1 from public.voucher_orders where voucher_code = v_code);
  end loop;
  return v_code;
end;
$$;

-- ============================================
-- MOTIVY POUKAZŮ (šablony)
-- ============================================
-- Obrázky motivů se nahrávají přes GitHub do složky galerie/Poukazy/sablony/
-- a v administraci se z nich vybírá. Každý motiv má vlastní oblast, kam se
-- na poukaz napíše text (hodnota, služby, věnování, kód a platnost).
create table if not exists public.voucher_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 60),
  image_path text not null check (image_path ~* '^galerie/[^"''<>\\?#:]+\.(webp|jpe?g|png|avif)$'),
  -- Oblast pro text v procentech šířky a výšky obrázku, od levého horního rohu.
  text_left numeric(5, 2) not null default 12 check (text_left >= 0 and text_left < 100),
  text_top numeric(5, 2) not null default 52 check (text_top >= 0 and text_top < 100),
  text_width numeric(5, 2) not null default 76 check (text_width >= 5 and text_width <= 100),
  text_height numeric(5, 2) not null default 34 check (text_height >= 5 and text_height <= 100),
  text_color text not null default '#3b2a1e' check (text_color ~* '^#[0-9a-f]{6}$'),
  -- Nabízí se na webu k objednání.
  available boolean not null default false,
  sort_order integer not null default 0,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint voucher_templates_text_area_inside check (
    text_left + text_width <= 100.01 and text_top + text_height <= 100.01
  )
);

-- ============================================
-- NASTAVENÍ (jediný řádek)
-- ============================================
create table if not exists public.voucher_settings (
  id boolean primary key default true check (id),
  orders_enabled boolean not null default false,
  -- Částky nabízené jedním kliknutím. Vlastní částka musí být mezi
  -- min_amount a max_amount.
  preset_amounts integer[] not null default '{500,1000,1500,2000}' check (
    cardinality(preset_amounts) <= 8
    and array_position(preset_amounts, null) is null
    and 1 <= all(preset_amounts)
    and 100000 >= all(preset_amounts)
  ),
  min_amount integer not null default 200 check (min_amount between 1 and 100000),
  max_amount integer not null default 20000 check (max_amount between 1 and 100000),
  validity_months integer not null default 12 check (validity_months between 1 and 60),
  -- Účet pro platbu převodem. Číslo účtu se ukazuje zákazníkovi, IBAN je
  -- v QR kódu. Dokud je IBAN prázdný, QR kód se neukáže a zákazník se dozví,
  -- že mu platební údaje pošlete.
  account_number text not null default '' check (char_length(account_number) <= 40),
  iban text not null default '' check (iban = '' or iban ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$'),
  -- Jméno příjemce v QR platbě (bankovní aplikace ho ukáže při placení).
  account_name text not null default '' check (char_length(account_name) <= 35),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint voucher_settings_amount_range check (min_amount <= max_amount)
);

insert into public.voucher_settings (id) values (true) on conflict (id) do nothing;

-- ============================================
-- OBJEDNÁVKY
-- ============================================
create table if not exists public.voucher_orders (
  id uuid primary key default gen_random_uuid(),
  -- Číslo objednávky. Slouží i jako variabilní symbol platby.
  order_number integer generated always as identity (start with 1001) unique,
  -- new = čeká na vyřízení, approved = schválený (poukaz vystavený),
  -- redeemed = uplatněný, cancelled = zrušený
  status text not null default 'new' check (status in ('new', 'approved', 'redeemed', 'cancelled')),
  template_id uuid references public.voucher_templates (id) on delete set null,
  template_name text not null default '',
  -- Částka na poukazu (0 = jen služby) a vybrané služby. Služby se ukládají
  -- i s cenou v okamžiku objednávky, pozdější změna ceníku je nezmění.
  amount_czk integer not null default 0 check (amount_czk between 0 and 100000),
  items jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  total_czk integer not null check (total_czk between 1 and 200000),
  dedication text not null default '' check (char_length(dedication) <= 300),
  delivery text not null check (delivery in ('digital', 'physical')),
  payment text not null check (payment in ('transfer', 'cash')),
  customer_name text not null check (char_length(btrim(customer_name)) between 2 and 80),
  customer_email text not null check (char_length(customer_email) between 3 and 254),
  customer_phone text not null default '' check (char_length(customer_phone) <= 30),
  customer_note text not null default '' check (char_length(customer_note) <= 600),
  voucher_code text not null unique default public.voucher_new_code(),
  -- Text hodnoty na poukazu. Prázdný = administrace ho sestaví z obsahu
  -- objednávky. Upravit se dá před schválením.
  voucher_text text not null default '' check (char_length(voucher_text) <= 600),
  valid_until date,
  paid_at timestamptz,
  approved_at timestamptz,
  redeemed_at timestamptz,
  admin_note text not null default '' check (char_length(admin_note) <= 2000),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  -- Hotově se platí jen při převzetí tištěného poukazu.
  constraint voucher_orders_cash_only_physical check (payment = 'transfer' or delivery = 'physical')
);

create index if not exists voucher_orders_status_idx
  on public.voucher_orders (status, created_at desc);

create index if not exists voucher_orders_created_idx
  on public.voucher_orders (created_at desc);

-- ============================================
-- AUTOMATICKÉ ÚDAJE PŘI ZMĚNÁCH
-- ============================================

create or replace function public.vouchers_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := timezone('utc', now());
  return new;
end;
$$;

drop trigger if exists voucher_templates_touch_updated_at_trigger on public.voucher_templates;
create trigger voucher_templates_touch_updated_at_trigger
before update on public.voucher_templates
for each row execute function public.vouchers_touch_updated_at();

drop trigger if exists voucher_settings_touch_updated_at_trigger on public.voucher_settings;
create trigger voucher_settings_touch_updated_at_trigger
before update on public.voucher_settings
for each row execute function public.vouchers_touch_updated_at();

-- U objednávek se při změně stavu doplní i čas schválení a uplatnění
-- a při schválení platnost poukazu podle nastavení, pokud ji správce nezadal.
create or replace function public.voucher_orders_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_months integer;
begin
  new.updated_at := timezone('utc', now());

  if new.status in ('approved', 'redeemed') and new.approved_at is null then
    new.approved_at := now();
  end if;

  if new.status = 'redeemed' and new.redeemed_at is null then
    new.redeemed_at := now();
  elsif new.status <> 'redeemed' then
    new.redeemed_at := null;
  end if;

  if new.status in ('approved', 'redeemed') and new.valid_until is null then
    select validity_months into v_months from public.voucher_settings where id;
    new.valid_until := ((now() at time zone 'Europe/Prague')::date
      + make_interval(months => coalesce(v_months, 12)))::date;
  end if;

  return new;
end;
$$;

drop trigger if exists voucher_orders_before_update_trigger on public.voucher_orders;
create trigger voucher_orders_before_update_trigger
before update on public.voucher_orders
for each row execute function public.voucher_orders_before_update();

-- ============================================
-- PŘÍSTUPOVÁ PRÁVA (RLS)
-- ============================================
-- Tabulky jsou jen pro správce z guestbook_admins. Veřejný web s nimi
-- pracuje výhradně přes funkce voucher_public_config a voucher_order_create
-- níže - objednávky jiných lidí si tak nikdo nepřečte.

alter table public.voucher_templates enable row level security;
alter table public.voucher_settings enable row level security;
alter table public.voucher_orders enable row level security;

drop policy if exists "Admins can read voucher templates" on public.voucher_templates;
create policy "Admins can read voucher templates"
  on public.voucher_templates for select
  to authenticated
  using (exists (select 1 from public.guestbook_admins where user_id = auth.uid()));

drop policy if exists "Admins can insert voucher templates" on public.voucher_templates;
create policy "Admins can insert voucher templates"
  on public.voucher_templates for insert
  to authenticated
  with check (exists (select 1 from public.guestbook_admins where user_id = auth.uid()));

drop policy if exists "Admins can update voucher templates" on public.voucher_templates;
create policy "Admins can update voucher templates"
  on public.voucher_templates for update
  to authenticated
  using (exists (select 1 from public.guestbook_admins where user_id = auth.uid()))
  with check (exists (select 1 from public.guestbook_admins where user_id = auth.uid()));

drop policy if exists "Admins can delete voucher templates" on public.voucher_templates;
create policy "Admins can delete voucher templates"
  on public.voucher_templates for delete
  to authenticated
  using (exists (select 1 from public.guestbook_admins where user_id = auth.uid()));

drop policy if exists "Admins can read voucher settings" on public.voucher_settings;
create policy "Admins can read voucher settings"
  on public.voucher_settings for select
  to authenticated
  using (exists (select 1 from public.guestbook_admins where user_id = auth.uid()));

drop policy if exists "Admins can update voucher settings" on public.voucher_settings;
create policy "Admins can update voucher settings"
  on public.voucher_settings for update
  to authenticated
  using (exists (select 1 from public.guestbook_admins where user_id = auth.uid()))
  with check (exists (select 1 from public.guestbook_admins where user_id = auth.uid()));

drop policy if exists "Admins can read voucher orders" on public.voucher_orders;
create policy "Admins can read voucher orders"
  on public.voucher_orders for select
  to authenticated
  using (exists (select 1 from public.guestbook_admins where user_id = auth.uid()));

drop policy if exists "Admins can update voucher orders" on public.voucher_orders;
create policy "Admins can update voucher orders"
  on public.voucher_orders for update
  to authenticated
  using (exists (select 1 from public.guestbook_admins where user_id = auth.uid()))
  with check (exists (select 1 from public.guestbook_admins where user_id = auth.uid()));

drop policy if exists "Admins can delete voucher orders" on public.voucher_orders;
create policy "Admins can delete voucher orders"
  on public.voucher_orders for delete
  to authenticated
  using (exists (select 1 from public.guestbook_admins where user_id = auth.uid()));

-- Nové objednávky vznikají jen přes voucher_order_create (kontroluje ceny
-- a limity). Přímý zápis do tabulky proto nesmí nikdo z webu.
revoke insert on public.voucher_orders from anon, authenticated;
revoke insert, delete on public.voucher_settings from anon, authenticated;

-- ============================================
-- OCHRANA PROTI SPAMU: rate-limit podle IP adresy
-- ============================================
-- Stejně jako u knihy návštěv a newsletteru: ukládá se jen IP adresa a čas,
-- záznamy se mažou po 2 dnech.
create table if not exists public.voucher_rate_limit (
  id bigint generated always as identity primary key,
  client_ip text,
  submitted_at timestamptz not null default now()
);

create index if not exists voucher_rate_limit_ip_idx
  on public.voucher_rate_limit (client_ip, submitted_at desc);

create index if not exists voucher_rate_limit_time_idx
  on public.voucher_rate_limit (submitted_at desc);

alter table public.voucher_rate_limit enable row level security;
-- Žádná RLS policy pro anon/authenticated - tabulka je přístupná jen přes
-- SECURITY DEFINER funkci níže.

-- ============================================
-- NABÍDKA PRO STRÁNKU OBJEDNÁVKY
-- ============================================
-- Vrátí všechno, co formulář potřebuje: jestli se objednávky přijímají,
-- motivy, částky a služby z ceníku. Číslo účtu se tu neposílá, to dostane
-- zákazník až po odeslání objednávky.
create or replace function public.voucher_public_config()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'enabled', s.orders_enabled
      and exists (select 1 from public.voucher_templates t where t.available),
    'presets', to_jsonb(s.preset_amounts),
    'min_amount', s.min_amount,
    'max_amount', s.max_amount,
    'validity_months', s.validity_months,
    'transfer_ready', s.iban <> '',
    'templates', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', t.id, 'name', t.name, 'image_path', t.image_path)
        order by t.sort_order, t.created_at
      )
      from public.voucher_templates t
      where t.available
    ), '[]'::jsonb),
    'services', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', v.id,
          'category', v.category,
          'name', v.name,
          'label', public.voucher_service_label(v.category, v.name),
          'duration_minutes', v.duration_minutes,
          'price_czk', v.price_czk,
          'sort_order', v.sort_order
        )
        order by v.category, v.sort_order, v.name
      )
      from public.services v
      where v.active and v.price_czk > 0
    ), '[]'::jsonb)
  )
  from public.voucher_settings s
  where s.id;
$$;

revoke all on function public.voucher_public_config() from public;
grant execute on function public.voucher_public_config() to anon, authenticated;

-- ============================================
-- VYTVOŘENÍ OBJEDNÁVKY
-- ============================================
-- Volá ji formulář na poukaz.html (JS/voucher-order.js) s jedním objektem:
--   { template_id, amount, service_ids: [...], dedication, delivery,
--     payment, name, email, phone, note }
-- Chyby určené návštěvníkovi mají kód P0001 a formulář zobrazí jejich text.
create or replace function public.voucher_order_create(p_order jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_settings public.voucher_settings;
  v_template public.voucher_templates;
  v_template_id uuid;
  v_amount_numeric numeric;
  v_amount integer;
  v_service_ids uuid[] := '{}';
  v_items jsonb;
  v_services_total integer;
  v_found integer;
  v_total integer;
  v_dedication text;
  v_delivery text;
  v_payment text;
  v_name text;
  v_email text;
  v_phone text;
  v_note text;
  v_ip text;
  v_order_number integer;
begin
  if p_order is null or jsonb_typeof(p_order) <> 'object' then
    raise exception 'Objednávku se nepodařilo přečíst. Obnovte prosím stránku a zkuste to znovu.';
  end if;

  select * into v_settings from public.voucher_settings where id;

  if not found or not v_settings.orders_enabled then
    raise exception 'Objednávky poukazů přes web jsou teď pozastavené. Poukaz můžete koupit v salonu nebo po telefonu.';
  end if;

  -- Typy hodnot. Nesmysl z upraveného prohlížeče skončí stejnou hláškou.
  begin
    v_template_id := nullif(btrim(coalesce(p_order ->> 'template_id', '')), '')::uuid;
    v_amount_numeric := coalesce(nullif(btrim(coalesce(p_order ->> 'amount', '')), '')::numeric, 0);

    if p_order -> 'service_ids' is not null and jsonb_typeof(p_order -> 'service_ids') <> 'null' then
      if jsonb_typeof(p_order -> 'service_ids') <> 'array' then
        raise exception using errcode = '22P02';
      end if;
      select coalesce(array_agg(e.value::uuid order by e.ord), '{}')
        into v_service_ids
      from jsonb_array_elements_text(p_order -> 'service_ids') with ordinality as e(value, ord);
    end if;
  exception when invalid_text_representation or numeric_value_out_of_range then
    raise exception 'Objednávku se nepodařilo přečíst. Obnovte prosím stránku a zkuste to znovu.';
  end;

  -- Motiv
  select * into v_template from public.voucher_templates where id = v_template_id and available;
  if not found then
    raise exception 'Vybraný motiv poukazu už není k dispozici. Obnovte prosím stránku a vyberte jiný.';
  end if;

  -- Částka: buď nabízená, nebo vlastní v povoleném rozsahu
  if v_amount_numeric < 0 or v_amount_numeric <> trunc(v_amount_numeric) or v_amount_numeric > 100000 then
    raise exception 'Částku zadejte prosím v celých korunách.';
  end if;
  v_amount := v_amount_numeric::integer;

  if v_amount > 0
     and not (v_amount = any(v_settings.preset_amounts))
     and (v_amount < v_settings.min_amount or v_amount > v_settings.max_amount) then
    raise exception 'Vlastní částka může být od % do %.',
      public.voucher_format_czk(v_settings.min_amount),
      public.voucher_format_czk(v_settings.max_amount);
  end if;

  -- Služby: jen aktivní z ceníku, každá nejvýš jednou, ceny z databáze
  if cardinality(v_service_ids) > 12 then
    raise exception 'Na jeden poukaz můžete vybrat nejvýš 12 služeb.';
  end if;

  if (select count(distinct t.x) from unnest(v_service_ids) as t(x)) <> cardinality(v_service_ids) then
    raise exception 'Některá služba je ve výběru dvakrát. Obnovte prosím stránku a zkuste to znovu.';
  end if;

  select
    coalesce(jsonb_agg(jsonb_build_object(
      'service_id', s.id,
      'label', public.voucher_service_label(s.category, s.name),
      'name', s.name,
      'category', s.category,
      'duration_minutes', s.duration_minutes,
      'price_czk', s.price_czk
    ) order by u.ord), '[]'::jsonb),
    coalesce(sum(s.price_czk), 0),
    count(*)
  into v_items, v_services_total, v_found
  from unnest(v_service_ids) with ordinality as u(id, ord)
  join public.services s on s.id = u.id and s.active and s.price_czk > 0;

  if v_found <> cardinality(v_service_ids) then
    raise exception 'Některá z vybraných služeb už v ceníku není. Obnovte prosím stránku a vyberte znovu.';
  end if;

  if v_amount = 0 and v_found = 0 then
    raise exception 'Vyberte prosím částku nebo alespoň jednu službu.';
  end if;

  v_total := v_amount + v_services_total;
  if v_total > 100000 then
    raise exception 'Tak vysokou hodnotu poukazu prosím domluvte se mnou osobně nebo po telefonu.';
  end if;

  -- Věnování: nejvýš 200 znaků na 4 řádcích, bez řídicích znaků
  v_dedication := replace(replace(coalesce(p_order ->> 'dedication', ''), E'\r\n', E'\n'), E'\r', E'\n');
  v_dedication := regexp_replace(v_dedication, '[\x01-\x09\x0b-\x1f\x7f]', '', 'g');
  v_dedication := regexp_replace(v_dedication, '[ ]+\n', E'\n', 'g');
  v_dedication := btrim(v_dedication, E' \n');
  if char_length(v_dedication) > 200 then
    raise exception 'Věnování může mít nejvýš 200 znaků.';
  end if;
  if char_length(v_dedication) - char_length(replace(v_dedication, E'\n', '')) > 3 then
    raise exception 'Věnování se musí vejít na 4 řádky.';
  end if;

  -- Podoba a platba
  v_delivery := coalesce(p_order ->> 'delivery', '');
  v_payment := coalesce(p_order ->> 'payment', '');
  if v_delivery not in ('digital', 'physical') then
    raise exception 'Vyberte prosím, jestli chcete poukaz digitální, nebo tištěný.';
  end if;
  if v_payment not in ('transfer', 'cash') then
    raise exception 'Vyberte prosím způsob platby.';
  end if;
  if v_payment = 'cash' and v_delivery <> 'physical' then
    raise exception 'Hotově se platí jen při převzetí tištěného poukazu.';
  end if;

  -- Kontakt
  v_name := regexp_replace(btrim(coalesce(p_order ->> 'name', '')), '\s+', ' ', 'g');
  if char_length(v_name) < 2 or char_length(v_name) > 80 then
    raise exception 'Vyplňte prosím své jméno.';
  end if;

  v_email := lower(btrim(coalesce(p_order ->> 'email', '')));
  if char_length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Zadejte prosím platnou e-mailovou adresu.';
  end if;

  v_phone := regexp_replace(coalesce(p_order ->> 'phone', ''), '[\s().-]', '', 'g');
  if v_phone <> '' and v_phone !~ '^\+?[0-9]{9,15}$' then
    raise exception 'Telefonní číslo nevypadá správně. Zkontrolujte ho prosím, nebo pole nechte prázdné.';
  end if;

  v_note := btrim(regexp_replace(coalesce(p_order ->> 'note', ''), '[\x01-\x09\x0b-\x1f\x7f]', '', 'g'));
  if char_length(v_note) > 500 then
    raise exception 'Poznámka může mít nejvýš 500 znaků.';
  end if;

  -- Limity proti zneužití
  begin
    v_ip := coalesce(
      nullif(current_setting('request.headers', true)::json ->> 'cf-connecting-ip', ''),
      nullif(btrim(split_part(current_setting('request.headers', true)::json ->> 'x-forwarded-for', ',', 1)), '')
    );
  exception when others then
    v_ip := null;
  end;

  if v_ip is not null then
    if (
      select count(*) from public.voucher_rate_limit
      where client_ip = v_ip and submitted_at > now() - interval '30 minutes'
    ) >= 5 then
      raise exception 'Z této adresy přišlo hodně objednávek za sebou. Zkuste to prosím za chvíli.';
    end if;

    if (
      select count(*) from public.voucher_rate_limit
      where client_ip = v_ip and submitted_at > now() - interval '24 hours'
    ) >= 12 then
      raise exception 'Dosáhli jste denního limitu objednávek z této adresy. Ozvěte se mi prosím telefonicky.';
    end if;
  end if;

  -- Pojistka proti útoku z mnoha adres najednou.
  if (
    select count(*) from public.voucher_rate_limit
    where submitted_at > now() - interval '1 hour'
  ) >= 30 then
    raise exception 'Právě přichází hodně objednávek najednou. Zkuste to prosím za chvíli.';
  end if;

  insert into public.voucher_rate_limit (client_ip) values (v_ip);
  delete from public.voucher_rate_limit where submitted_at < now() - interval '2 days';

  insert into public.voucher_orders (
    template_id, template_name, amount_czk, items, total_czk, dedication,
    delivery, payment, customer_name, customer_email, customer_phone, customer_note
  ) values (
    v_template.id, v_template.name, v_amount, v_items, v_total, v_dedication,
    v_delivery, v_payment, v_name, v_email, v_phone, v_note
  )
  returning order_number into v_order_number;

  return jsonb_build_object(
    'order_number', v_order_number,
    'total', v_total,
    'amount', v_amount,
    'items', v_items,
    'delivery', v_delivery,
    'payment', v_payment,
    'validity_months', v_settings.validity_months,
    'payment_info', case
      when v_payment = 'transfer' and v_settings.iban <> '' then jsonb_build_object(
        'iban', v_settings.iban,
        'account_number', v_settings.account_number,
        'account_name', v_settings.account_name,
        'variable_symbol', v_order_number::text,
        'message', 'Darkovy poukaz ' || v_order_number
      )
    end
  );
end;
$$;

revoke all on function public.voucher_order_create(jsonb) from public;
grant execute on function public.voucher_order_create(jsonb) to anon, authenticated;

-- Pomocné funkce volají jen funkce výše, z webu je volat nejde.
revoke all on function public.voucher_format_czk(integer) from public, anon, authenticated;
revoke all on function public.voucher_service_label(text, text) from public, anon, authenticated;
revoke all on function public.voucher_new_code() from public, anon, authenticated;
revoke all on function public.voucher_orders_before_update() from public, anon, authenticated;
revoke all on function public.vouchers_touch_updated_at() from public, anon, authenticated;

-- ============================================
-- UPOZORNĚNÍ E-MAILEM NA NOVOU OBJEDNÁVKU
-- ============================================
-- Prostý text přes Resend. Odpověď na e-mail půjde rovnou zákazníkovi.
create extension if not exists pg_net with schema extensions;

create or replace function public.voucher_orders_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_api_key text;
  v_to jsonb;
  v_from text;
  v_from_address text;
  v_recent_count int;
  v_lines text;
  v_text text;
begin
  select nullif(btrim(decrypted_secret), '') into v_api_key
  from vault.decrypted_secrets where name = 'guestbook_resend_api_key';

  -- Adresa pro objednávky, jinak stejná jako pro knihu návštěv.
  select jsonb_agg(btrim(address)) into v_to
  from vault.decrypted_secrets,
       unnest(string_to_array(decrypted_secret, ',')) as address
  where name = 'voucher_notify_to' and btrim(address) <> '';

  if v_to is null then
    select jsonb_agg(btrim(address)) into v_to
    from vault.decrypted_secrets,
         unnest(string_to_array(decrypted_secret, ',')) as address
    where name = 'guestbook_notify_to' and btrim(address) <> '';
  end if;

  if v_api_key is null or v_to is null then
    return new;
  end if;

  -- Pojistka proti záplavě e-mailů (a vyčerpání denního limitu Resend).
  select count(*) into v_recent_count
  from public.voucher_orders
  where created_at > now() - interval '1 hour';

  if v_recent_count > 15 then
    return new;
  end if;

  -- Odesílatel: adresa z nastavení knihy návštěv, jen s jiným jménem.
  select btrim(decrypted_secret) into v_from
  from vault.decrypted_secrets where name = 'guestbook_notify_from';

  v_from_address := coalesce(
    substring(v_from from '<([^<>]+)>'),
    nullif(v_from, ''),
    'onboarding@resend.dev'
  );

  select string_agg(line, E'\n' order by ord) into v_lines
  from (
    select 0 as ord, '  • Částka ' || public.voucher_format_czk(new.amount_czk) as line
    where new.amount_czk > 0
    union all
    select item.ord, '  • ' || (item.value ->> 'label') || ' (' || (item.value ->> 'duration_minutes') || ' min) – '
      || public.voucher_format_czk((item.value ->> 'price_czk')::integer)
    from jsonb_array_elements(new.items) with ordinality as item(value, ord)
  ) as rows;

  v_text := concat_ws(E'\n',
    'Na webu přišla nová objednávka dárkového poukazu.',
    '',
    'Objednávka č. ' || new.order_number || ' · '
      || to_char(new.created_at at time zone 'Europe/Prague', 'DD.MM.YYYY HH24:MI'),
    'Celkem: ' || public.voucher_format_czk(new.total_czk),
    '',
    'Obsah poukazu:',
    v_lines,
    '',
    'Motiv: ' || new.template_name,
    'Podoba: ' || case new.delivery
      when 'digital' then 'digitální – poslat e-mailem'
      else 'tištěný – vyzvednutí v salonu'
    end,
    'Platba: ' || case new.payment
      when 'transfer' then 'převodem na účet (variabilní symbol ' || new.order_number || ')'
      else 'hotově při převzetí'
    end,
    case when new.dedication <> '' then E'Věnování:\n' || new.dedication end,
    '',
    'Objednává: ' || new.customer_name,
    'E-mail: ' || new.customer_email,
    case when new.customer_phone <> '' then 'Telefon: ' || new.customer_phone end,
    case when new.customer_note <> '' then E'Poznámka:\n' || new.customer_note end,
    '',
    'Odpovědí na tento e-mail napíšete rovnou zákazníkovi.',
    'Poukaz schválíte a stáhnete v administraci:',
    'https://auramichaell.cz/admin.html'
  );

  perform net.http_post(
    url := 'https://api.resend.com/emails',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || v_api_key
    ),
    body := jsonb_build_object(
      'from', 'Objednávky poukazů <' || v_from_address || '>',
      'to', v_to,
      'reply_to', new.customer_email,
      'subject', 'Objednávka poukazu č. ' || new.order_number || ' – '
        || public.voucher_format_czk(new.total_czk),
      'text', v_text
    )
  );

  return new;
exception when others then
  -- Upozornění je jen pohodlí - kvůli chybě v něm se objednávka nesmí ztratit.
  raise warning 'Upozornění na objednávku poukazu se nepodařilo připravit: %', sqlerrm;
  return new;
end;
$$;

revoke all on function public.voucher_orders_notify() from public, anon, authenticated;

drop trigger if exists voucher_orders_notify_trigger on public.voucher_orders;
create trigger voucher_orders_notify_trigger
after insert on public.voucher_orders
for each row execute function public.voucher_orders_notify();
