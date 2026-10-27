-- This version follows the POS migrations that already used 20261025000000.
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

  select count(*)
  into v_total_count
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
        'vehicle_type', page_rows.vehicle_type,
        'goods_type', page_rows.goods_type,
        'total_amount', page_rows.total_amount,
        'issued_at', page_rows.issued_at
      ) order by page_rows.issued_at desc, page_rows.id desc
    ),
    '[]'::jsonb
  )
  into v_records
  from (
    select
      ticket.id,
      ticket.transaction_id,
      ticket.vehicle_type,
      ticket.goods_type,
      ticket.total_amount,
      ticket.issued_at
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
