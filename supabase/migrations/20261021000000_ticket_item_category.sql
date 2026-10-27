alter table public.ticket_items
  add column if not exists category text;
do $$
begin
  if to_regclass('public.inflow_tariff_goods') is not null then
    execute $backfill$
      with unambiguous_goods as (
        select lower(btrim(label)) as normalized_label, max(category::text) as category
        from public.inflow_tariff_goods
        group by lower(btrim(label))
        having count(distinct category) = 1
      )
      update public.ticket_items item
      set category = goods.category
      from unambiguous_goods goods
      where item.category is null
        and lower(btrim(item.goods_type)) = goods.normalized_label
    $backfill$;
  end if;
end;
$$;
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
begin
  if not public.is_eligible_delivery_user() then
    raise exception 'DELIVERY_ACCESS_FORBIDDEN: An active delivery account is required.' using errcode = '42501';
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
    id, queue_record_id, transaction_id, ticket_no, vehicle_number, vehicle_type,
    goods_type, unloading_time, suggested_unloading_time, total_amount, issued_at,
    issued_at_display, issued_by_operator_id, issued_by_operator_name, synced, synced_at
  ) values (
    p_ticket->>'id', nullif(p_ticket->>'queue_record_id', ''), p_ticket->>'transaction_id',
    p_ticket->>'ticket_no', p_ticket->>'vehicle_number', p_ticket->>'vehicle_type',
    p_ticket->>'goods_type', p_ticket->>'unloading_time', p_ticket->>'suggested_unloading_time',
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
