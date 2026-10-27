begin;
create or replace function public.get_daily_peak_delivery_hours(p_date date)
returns table (
  hour_of_day integer,
  vehicle_count bigint
)
language sql
stable
strict
security definer
set search_path = ''
as $$
  select
    extract(hour from completed.arrived_at at time zone 'Asia/Manila')::integer as hour_of_day,
    count(*)::bigint as vehicle_count
  from public.completed_unloading_records completed
  where public.is_eligible_delivery_user()
    and completed.arrived_at is not null
    and completed.arrived_at >= (p_date::timestamp at time zone 'Asia/Manila')
    and completed.arrived_at < ((p_date + 1)::timestamp at time zone 'Asia/Manila')
  group by 1
  order by 1;
$$;
revoke all on function public.get_daily_peak_delivery_hours(date) from public, anon, authenticated;
grant execute on function public.get_daily_peak_delivery_hours(date) to authenticated;
commit;
