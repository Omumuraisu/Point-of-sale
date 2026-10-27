begin;

alter table public.products_list
  add column if not exists previous_price_per_unit numeric,
  add column if not exists previous_unit text;

alter table public.sales_transaction
  add column if not exists previous_unit_price_php numeric,
  add column if not exists previous_sold_unit text;

alter table public.products_list
  drop constraint if exists products_list_previous_price_pair_check;
alter table public.products_list
  add constraint products_list_previous_price_pair_check check (
    (previous_price_per_unit is null and previous_unit is null)
    or (previous_price_per_unit is not null and previous_unit is not null
        and previous_price_per_unit > 0 and previous_price_per_unit < 'Infinity'::numeric and btrim(previous_unit) <> '')
  );

alter table public.sales_transaction
  drop constraint if exists sales_transaction_previous_price_pair_check;
alter table public.sales_transaction
  add constraint sales_transaction_previous_price_pair_check check (
    (previous_unit_price_php is null and previous_sold_unit is null)
    or (previous_unit_price_php is not null and previous_sold_unit is not null
        and previous_unit_price_php > 0 and previous_unit_price_php < 'Infinity'::numeric and btrim(previous_sold_unit) <> '')
  );

create or replace function public.create_catalog_listing(
  p_listing_id text,
  p_stall_number text,
  p_name text,
  p_main_category text,
  p_section text,
  p_price numeric,
  p_unit text,
  p_category_id text,
  p_category_label text,
  p_variant text default ''::text
) returns public.products_list
language plpgsql security definer set search_path to ''
as $function$
declare
  prod uuid;
  result public.products_list;
  normalized_unit text;
  now_ms bigint := (extract(epoch from now()) * 1000)::bigint;
begin
  if auth.uid() is null or not public.can_manage_stall_catalog(p_stall_number) then
    raise exception 'Not authorized for this stall' using errcode = '42501';
  end if;
  if p_price is null or p_price <= 0 or p_price >= 'Infinity'::numeric
     or coalesce(btrim(p_unit), '') = '' or coalesce(btrim(p_listing_id), '') = '' then
    raise exception 'Positive price, unit and listing ID are required';
  end if;

  normalized_unit := public.price_unit(p_unit);
  prod := public.ensure_price_product(p_main_category, p_section, p_name, p_variant);

  select * into result from public.products_list where id = p_listing_id;
  if found and (result.stall_number <> p_stall_number or result.catalog_product_id is distinct from prod) then
    raise exception 'Listing ID already belongs to another listing';
  end if;

  select * into result
  from public.products_list
  where stall_number = p_stall_number and catalog_product_id = prod and archived_at is null
  for update;

  if found then
    update public.products_list
    set name = btrim(p_name), category_id = p_category_id, category_label = p_category_label,
        previous_price_per_unit = case
          when price_per_unit is distinct from p_price or unit is distinct from normalized_unit then price_per_unit
          else previous_price_per_unit end,
        previous_unit = case
          when price_per_unit is distinct from p_price or unit is distinct from normalized_unit then unit
          else previous_unit end,
        price_per_unit = p_price, unit = normalized_unit, updated_at_ms = now_ms
    where id = result.id returning * into result;
    return result;
  end if;

  insert into public.products_list(
    id, stall_number, name, category_id, category_label, price_per_unit, unit,
    created_at_ms, updated_at_ms, catalog_product_id, archived_at
  ) values (
    p_listing_id, p_stall_number, btrim(p_name), p_category_id, p_category_label,
    p_price, normalized_unit, now_ms, now_ms, prod, null
  ) returning * into result;
  return result;
exception when unique_violation then
  select * into result from public.products_list
  where stall_number = p_stall_number and catalog_product_id = prod and archived_at is null;
  if result.id is null then raise; end if;
  update public.products_list
  set previous_price_per_unit = case
        when price_per_unit is distinct from p_price or unit is distinct from normalized_unit then price_per_unit
        else previous_price_per_unit end,
      previous_unit = case
        when price_per_unit is distinct from p_price or unit is distinct from normalized_unit then unit
        else previous_unit end,
      price_per_unit = p_price, unit = normalized_unit, updated_at_ms = now_ms
  where id = result.id returning * into result;
  return result;
end
$function$;

create or replace function public.create_catalog_listing_with_history(
  p_listing_id text,
  p_stall_number text,
  p_name text,
  p_main_category text,
  p_section text,
  p_price numeric,
  p_unit text,
  p_category_id text,
  p_category_label text,
  p_variant text,
  p_previous_price numeric,
  p_previous_unit text
) returns public.products_list
language plpgsql security definer set search_path to ''
as $function$
declare result public.products_list;
begin
  if (p_previous_price is null) <> (p_previous_unit is null)
     or (p_previous_price is not null and (p_previous_price <= 0
       or p_previous_price >= 'Infinity'::numeric or btrim(p_previous_unit) = '')) then
    raise exception 'Previous price and unit must be a valid pair' using errcode = '22023';
  end if;
  select * into result from public.create_catalog_listing(
    p_listing_id, p_stall_number, p_name, p_main_category, p_section,
    p_price, p_unit, p_category_id, p_category_label, p_variant
  );
  if p_previous_price is not null then
    update public.products_list
    set previous_price_per_unit = p_previous_price,
        previous_unit = public.price_unit(p_previous_unit)
    where id = result.id
    returning * into result;
  end if;
  return result;
end
$function$;

create or replace function public.update_catalog_listing(
  p_listing_id text, p_stall_number text, p_price numeric, p_unit text
) returns public.products_list
language plpgsql security definer set search_path to ''
as $function$
declare
  result public.products_list;
  normalized_unit text;
begin
  if auth.uid() is null or not public.can_manage_stall_catalog(p_stall_number) then
    raise exception 'Not authorized for this stall' using errcode = '42501';
  end if;
  if p_price is null or p_price <= 0 or p_price >= 'Infinity'::numeric or coalesce(btrim(p_unit), '') = '' then
    raise exception 'Positive price and unit are required';
  end if;
  normalized_unit := public.price_unit(p_unit);
  update public.products_list
  set previous_price_per_unit = case
        when price_per_unit is distinct from p_price or unit is distinct from normalized_unit then price_per_unit
        else previous_price_per_unit end,
      previous_unit = case
        when price_per_unit is distinct from p_price or unit is distinct from normalized_unit then unit
        else previous_unit end,
      price_per_unit = p_price,
      unit = normalized_unit,
      updated_at_ms = (extract(epoch from now()) * 1000)::bigint
  where id = p_listing_id and stall_number = p_stall_number and archived_at is null
  returning * into result;
  if result.id is null then raise exception 'Listing not found' using errcode = 'P0002'; end if;
  return result;
end
$function$;

create or replace function public.update_catalog_listing_with_history(
  p_listing_id text,
  p_stall_number text,
  p_price numeric,
  p_unit text,
  p_previous_price numeric,
  p_previous_unit text
) returns public.products_list
language plpgsql security definer set search_path to ''
as $function$
declare result public.products_list;
begin
  if (p_previous_price is null) <> (p_previous_unit is null)
     or (p_previous_price is not null and (p_previous_price <= 0
       or p_previous_price >= 'Infinity'::numeric or btrim(p_previous_unit) = '')) then
    raise exception 'Previous price and unit must be a valid pair' using errcode = '22023';
  end if;
  select * into result from public.update_catalog_listing(
    p_listing_id, p_stall_number, p_price, p_unit
  );
  if p_previous_price is not null then
    update public.products_list
    set previous_price_per_unit = p_previous_price,
        previous_unit = public.price_unit(p_previous_unit)
    where id = result.id
    returning * into result;
  end if;
  return result;
end
$function$;

drop function if exists public.get_catalog_listings(text);
create function public.get_catalog_listings(p_stall_number text)
returns table(
  id text, stall_number text, name text, category_id text, category_label text,
  price_per_unit numeric, unit text, previous_price_per_unit numeric, previous_unit text,
  created_at_ms bigint, updated_at_ms bigint,
  catalog_product_id uuid, archived_at timestamptz,
  main_category text, section_name text, catalog_variant text
)
language plpgsql security definer stable set search_path to ''
as $function$
begin
  if auth.uid() is null or not public.can_manage_stall_catalog(p_stall_number) then
    raise exception 'Not authorized for this stall' using errcode = '42501';
  end if;
  return query
    select l.id, l.stall_number, l.name, l.category_id, l.category_label,
      l.price_per_unit, l.unit, l.previous_price_per_unit, l.previous_unit,
      l.created_at_ms, l.updated_at_ms, l.catalog_product_id, l.archived_at,
      c.name, s.name, p.variant
    from public.products_list l
    left join public.product_catalog p on p.id = l.catalog_product_id
    left join public.product_sections s on s.id = p.section_id
    left join public.product_categories c on c.id = s.category_id
    where l.stall_number = p_stall_number and l.archived_at is null
    order by coalesce(l.updated_at_ms, l.created_at_ms) desc;
end
$function$;

create or replace function public.record_open_stall_sale(
    p_business_id bigint,
    p_client_order_key text,
    p_paid_amount numeric,
    p_rows jsonb
)
returns table (
    order_id bigint,
    completed_at timestamptz,
    total_due_php numeric,
    paid_amount_php numeric,
    change_amount_php numeric
)
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_account_id bigint;
    v_stall_id public.business.stall_id%type;
    v_stall_number text;
    v_is_open boolean;
    v_total_due numeric;
    v_completed_at timestamptz := now();
    v_order public.sales_order%rowtype;
begin
    if auth.uid() is null or not public.can_manage_business_operating_status(p_business_id) then
        raise exception 'SALE_FORBIDDEN: Only the owner, approved personnel, or a developer can record sales.' using errcode = '42501';
    end if;
    if p_client_order_key is null or char_length(btrim(p_client_order_key)) not between 8 and 200 then
        raise exception 'SALE_ORDER_KEY_INVALID: A valid checkout key is required.' using errcode = '22023';
    end if;
    if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
        raise exception 'SALE_ROWS_REQUIRED: At least one sale row is required.' using errcode = '22023';
    end if;

    v_account_id := public.current_pos_account_id();
    perform pg_advisory_xact_lock(hashtextextended(v_account_id::text || ':' || btrim(p_client_order_key), 0));
    select * into v_order from public.sales_order o
    where o.account_id = v_account_id and o.client_order_key = btrim(p_client_order_key) for update;
    if found then
        if v_order.business_id <> p_business_id then
            raise exception 'SALE_ORDER_KEY_MISMATCH: This checkout key belongs to another business.' using errcode = '23514';
        end if;
        return query select v_order.order_id, v_order.completed_at, v_order.total_due_php,
            v_order.paid_amount_php, v_order.change_amount_php;
        return;
    end if;

    select coalesce(b.stall_id, st.stall_id), coalesce(b.stall_number, b.stall_no)
    into v_stall_id, v_stall_number
    from public.business b
    left join public.stalls st on st.stall_number = coalesce(b.stall_number, b.stall_no)
    where b.business_id = p_business_id;
    if not found or v_stall_id is null then
        raise exception 'SALE_BUSINESS_REQUIRED: The selected business has no valid stall.' using errcode = '23503';
    end if;

    select s.is_open into v_is_open from public.business_operating_status s
    where s.business_id = p_business_id for share;
    if not found or not coalesce(v_is_open, false) then
        raise exception 'STALL_CLOSED: Open the stall before starting a sale.' using errcode = 'P0001';
    end if;

    if exists (
        select 1 from jsonb_to_recordset(p_rows) as r(
            category text, product text, quantity_sold_kg numeric, sold_quantity numeric,
            unit_price_php numeric, previous_unit_price_php numeric, previous_sold_unit text
        )
        where coalesce(btrim(r.category), '') = ''
           or coalesce(btrim(r.product), '') = ''
           or r.quantity_sold_kg is null or r.quantity_sold_kg <= 0 or r.quantity_sold_kg >= 'Infinity'::numeric
           or r.unit_price_php is null or r.unit_price_php < 0 or r.unit_price_php >= 'Infinity'::numeric
           or ((r.previous_unit_price_php is null) <> (r.previous_sold_unit is null))
           or (r.previous_unit_price_php is not null and (r.previous_unit_price_php <= 0
               or r.previous_unit_price_php >= 'Infinity'::numeric or btrim(r.previous_sold_unit) = ''))
    ) then
        raise exception 'SALE_ROW_INVALID: Product, category, positive quantity, and valid prices are required.' using errcode = '22023';
    end if;

    select sum(r.quantity_sold_kg * r.unit_price_php) into v_total_due
    from jsonb_to_recordset(p_rows) as r(quantity_sold_kg numeric, unit_price_php numeric);
    if v_total_due is null or v_total_due <= 0 or v_total_due >= 'Infinity'::numeric then
        raise exception 'SALE_TOTAL_INVALID: The calculated sale total must be positive.' using errcode = '22023';
    end if;
    if p_paid_amount is null or p_paid_amount < v_total_due or p_paid_amount >= 'Infinity'::numeric then
        raise exception 'SALE_PAYMENT_INVALID: The paid amount must cover the calculated total.' using errcode = '22023';
    end if;

    insert into public.sales_order (
        client_order_key, business_id, stall_id, stall_number, account_id,
        username, total_due_php, paid_amount_php, completed_at
    ) values (
        btrim(p_client_order_key), p_business_id, v_stall_id, v_stall_number, v_account_id,
        coalesce((p_rows -> 0 ->> 'username'), ''), v_total_due, p_paid_amount, v_completed_at
    ) returning * into v_order;

    insert into public.sales_transaction (
        order_id, business_id, stall_id, stall_number, account_id, username, category, product,
        product_listing_id, catalog_product_id, quantity_sold_kg, sold_quantity,
        sold_unit, unit_price_php, previous_unit_price_php, previous_sold_unit,
        transaction_date, sync_date
    )
    select v_order.order_id, p_business_id, v_stall_id, v_stall_number, v_account_id,
        coalesce(r.username, ''), r.category, r.product, r.product_listing_id, r.catalog_product_id,
        r.quantity_sold_kg, coalesce(r.sold_quantity, r.quantity_sold_kg), r.sold_unit,
        r.unit_price_php, r.previous_unit_price_php, r.previous_sold_unit,
        v_completed_at, v_completed_at
    from jsonb_to_recordset(p_rows) as r(
        username text, category text, product text, product_listing_id text, catalog_product_id uuid,
        quantity_sold_kg numeric, sold_quantity numeric, sold_unit text, unit_price_php numeric,
        previous_unit_price_php numeric, previous_sold_unit text
    );

    return query select v_order.order_id, v_order.completed_at, v_order.total_due_php,
        v_order.paid_amount_php, v_order.change_amount_php;
end;
$$;

revoke all on function public.create_catalog_listing(text,text,text,text,text,numeric,text,text,text,text) from public;
revoke all on function public.create_catalog_listing_with_history(text,text,text,text,text,numeric,text,text,text,text,numeric,text) from public;
revoke all on function public.update_catalog_listing(text,text,numeric,text) from public;
revoke all on function public.update_catalog_listing_with_history(text,text,numeric,text,numeric,text) from public;
revoke all on function public.get_catalog_listings(text) from public;
revoke all on function public.record_open_stall_sale(bigint,text,numeric,jsonb) from public;
grant execute on function public.create_catalog_listing(text,text,text,text,text,numeric,text,text,text,text) to authenticated;
grant execute on function public.create_catalog_listing_with_history(text,text,text,text,text,numeric,text,text,text,text,numeric,text) to authenticated;
grant execute on function public.update_catalog_listing(text,text,numeric,text) to authenticated;
grant execute on function public.update_catalog_listing_with_history(text,text,numeric,text,numeric,text) to authenticated;
grant execute on function public.get_catalog_listings(text) to authenticated;
grant execute on function public.record_open_stall_sale(bigint,text,numeric,jsonb) to authenticated;

commit;
