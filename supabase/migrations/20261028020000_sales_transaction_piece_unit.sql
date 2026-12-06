begin;

alter table public.sales_transaction
  drop constraint if exists sales_transaction_unit_snapshot_check;

alter table public.sales_transaction
  add constraint sales_transaction_unit_snapshot_check check (
    (sold_quantity is null and sold_unit is null)
    or (
      sold_quantity is not null
      and sold_quantity > 0
      and sold_quantity < 'Infinity'::numeric
      and sold_unit is not null
      and lower(btrim(sold_unit)) in ('piece', 'pieces', 'kg', 'g', 'mg', 'l', 'ml')
    )
  ) not valid;

commit;
