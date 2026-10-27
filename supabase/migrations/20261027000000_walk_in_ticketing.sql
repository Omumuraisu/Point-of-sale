alter table public.ticket_transactions
  add column if not exists ticket_type text not null default 'vehicle';
alter table public.ticket_transactions
  alter column vehicle_number drop not null,
  alter column vehicle_type drop not null,
  alter column unloading_time drop not null,
  alter column suggested_unloading_time drop not null;
alter table public.ticket_transactions
  drop constraint if exists ticket_transactions_ticket_type_check;
alter table public.ticket_transactions
  add constraint ticket_transactions_ticket_type_check check (
    (ticket_type = 'vehicle')
    or (
      ticket_type = 'walk_in'
      and queue_record_id is null
      and vehicle_number is null
      and vehicle_type is null
      and unloading_time is null
      and suggested_unloading_time is null
    )
  );
create or replace function public.sync_ticket_issue(
  p_ticket jsonb,
  p_unloading_session jsonb default null,
  p_queue_record_id_to_delete text default null
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_item jsonb;
  v_synced_at timestamptz := now();
  v_ticket_type text := coalesce(nullif(p_ticket->>'ticket_type', ''), 'vehicle');
begin
  if not public.is_eligible_delivery_user() then
    raise exception 'DELIVERY_ACCESS_FORBIDDEN: An active delivery account is required.' using errcode = '42501';
  end if;
  if v_ticket_type not in ('vehicle', 'walk_in') then
    raise exception 'INVALID_TICKET_TYPE' using errcode = '22023';
  end if;
  if v_ticket_type = 'walk_in' and (p_unloading_session is not null or p_queue_record_id_to_delete is not null) then
    raise exception 'WALK_IN_VEHICLE_LINK_FORBIDDEN' using errcode = '22023';
  end if;
  if not public.delivery_assignment_is_allowed(nullif(p_ticket->>'issued_by_operator_id', '')::bigint) then
    raise exception 'DELIVERY_ASSIGNMENT_FORBIDDEN' using errcode = '42501';
  end if;
  if p_unloading_session is not null and not public.delivery_assignment_is_allowed(
    nullif(p_unloading_session->>'assigned_operator_id', '')::bigint
  ) then
    raise exception 'DELIVERY_ASSIGNMENT_FORBIDDEN' using errcode = '42501';
  end if;

  insert into public.ticket_transactions(
    id, ticket_type, queue_record_id, transaction_id, ticket_no, vehicle_number, vehicle_type,
    goods_type, unloading_time, suggested_unloading_time, total_amount, issued_at,
    issued_at_display, issued_by_operator_id, issued_by_operator_name, synced, synced_at
  ) values (
    p_ticket->>'id', v_ticket_type, nullif(p_ticket->>'queue_record_id', ''),
    p_ticket->>'transaction_id', p_ticket->>'ticket_no', nullif(p_ticket->>'vehicle_number', ''),
    nullif(p_ticket->>'vehicle_type', ''), p_ticket->>'goods_type',
    nullif(p_ticket->>'unloading_time', ''), nullif(p_ticket->>'suggested_unloading_time', ''),
    (p_ticket->>'total_amount')::numeric, (p_ticket->>'issued_at')::timestamptz,
    p_ticket->>'issued_at_display', nullif(p_ticket->>'issued_by_operator_id', '')::bigint,
    nullif(p_ticket->>'issued_by_operator_name', ''), true, v_synced_at
  ) on conflict (id) do update set synced = true, synced_at = excluded.synced_at
  returning synced_at into v_synced_at;

  for v_item in select value from jsonb_array_elements(coalesce(p_ticket->'items', '[]'::jsonb)) loop
    insert into public.ticket_items(
      id, ticket_transaction_id, category, goods_type, qty, unit, fee, fee_rate
    ) values (
      v_item->>'id', p_ticket->>'id', nullif(v_item->>'category', ''), v_item->>'goods_type',
      (v_item->>'qty')::integer, v_item->>'unit', (v_item->>'fee')::numeric,
      (v_item->>'fee_rate')::numeric
    ) on conflict (id) do update
      set category = coalesce(ticket_items.category, excluded.category);
  end loop;

  if p_unloading_session is not null then
    insert into public.unloading_sessions(
      id, queue_record_id, queue_number, vehicle_number, vehicle_type, product_category,
      arrived_at, started_at, estimated_minutes, estimated_label,
      assigned_operator_id, assigned_operator_name
    ) values (
      p_unloading_session->>'id', p_unloading_session->>'queue_record_id',
      (p_unloading_session->>'queue_number')::integer, p_unloading_session->>'vehicle_number',
      p_unloading_session->>'vehicle_type', p_unloading_session->>'product_category',
      nullif(p_unloading_session->>'arrived_at', '')::timestamptz,
      (p_unloading_session->>'started_at')::timestamptz,
      (p_unloading_session->>'estimated_minutes')::integer, p_unloading_session->>'estimated_label',
      nullif(p_unloading_session->>'assigned_operator_id', '')::bigint,
      nullif(p_unloading_session->>'assigned_operator_name', '')
    ) on conflict (id) do nothing;
  end if;

  if p_queue_record_id_to_delete is not null then
    delete from public.queue_records where id = p_queue_record_id_to_delete;
  end if;
  return v_synced_at;
end;
$$;
revoke all on function public.sync_ticket_issue(jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.sync_ticket_issue(jsonb, jsonb, text) to authenticated, service_role;
create or replace function public.get_ticket_transaction_history(
  p_start_inclusive timestamptz,
  p_end_exclusive timestamptz,
  p_page integer,
  p_page_size integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_total_count bigint;
  v_total_pages integer;
  v_page integer;
  v_records jsonb;
begin
  if not public.is_eligible_delivery_user() then
    raise exception 'DELIVERY_ACCESS_FORBIDDEN: An active delivery account is required.'
      using errcode = '42501';
  end if;
  if (p_start_inclusive is null) <> (p_end_exclusive is null)
     or (p_start_inclusive is not null and p_end_exclusive <= p_start_inclusive) then
    raise exception 'INVALID_TICKET_HISTORY_RANGE' using errcode = '22023';
  end if;
  if p_page is null or p_page < 1
     or p_page_size is null or p_page_size < 1 or p_page_size > 100 then
    raise exception 'INVALID_TICKET_HISTORY_PAGE' using errcode = '22023';
  end if;

  select count(*) into v_total_count
  from public.ticket_transactions ticket
  where p_start_inclusive is null
     or (ticket.issued_at >= p_start_inclusive and ticket.issued_at < p_end_exclusive);

  v_total_pages := greatest(1, ceil(v_total_count::numeric / p_page_size)::integer);
  v_page := least(p_page, v_total_pages);

  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'id', page_rows.id,
        'transaction_id', page_rows.transaction_id,
        'ticket_type', page_rows.ticket_type,
        'vehicle_type', page_rows.vehicle_type,
        'goods_type', page_rows.goods_type,
        'total_amount', page_rows.total_amount,
        'issued_at', page_rows.issued_at
      ) order by page_rows.issued_at desc, page_rows.id desc
    ),
    '[]'::jsonb
  ) into v_records
  from (
    select ticket.id, ticket.transaction_id, ticket.ticket_type, ticket.vehicle_type,
      ticket.goods_type, ticket.total_amount, ticket.issued_at
    from public.ticket_transactions ticket
    where p_start_inclusive is null
       or (ticket.issued_at >= p_start_inclusive and ticket.issued_at < p_end_exclusive)
    order by ticket.issued_at desc, ticket.id desc
    limit p_page_size
    offset (v_page - 1) * p_page_size
  ) page_rows;

  return pg_catalog.jsonb_build_object(
    'records', v_records,
    'total_count', v_total_count,
    'page', v_page,
    'page_size', p_page_size,
    'total_pages', v_total_pages
  );
end;
$$;
revoke all on function public.get_ticket_transaction_history(timestamptz, timestamptz, integer, integer)
  from public, anon, authenticated;
grant execute on function public.get_ticket_transaction_history(timestamptz, timestamptz, integer, integer)
  to authenticated;
