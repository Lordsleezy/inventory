-- Stocked qty 0 must be sold (out of stock); receive can revive it.
begin;
select plan(4);

select has_function('public', 'finalize_sale_qty', 'finalize_sale_qty still exists');

select ok(
  position('state = case when v_left <= 0 then ''sold''' in pg_get_functiondef('public.finalize_sale_qty(text,text,integer,integer,text,text,text,text,text,text,uuid,integer,uuid)'::regprocedure)) > 0,
  'finalize_sale_qty marks stocked qty 0 as sold'
);

select ok(
  position('''sold''' in pg_get_functiondef('public.portal_stock_receive_add(uuid,text,integer,text)'::regprocedure)) > 0
  and position('state=''available''' in pg_get_functiondef('public.portal_stock_receive_add(uuid,text,integer,text)'::regprocedure)) > 0,
  'portal_stock_receive_add can revive sold stocked SKUs'
);

select ok(
  position('''sold''' in pg_get_functiondef('public.portal_stock_add(text,integer,integer)'::regprocedure)) > 0,
  'portal_stock_add accepts sold stocked SKUs'
);

select * from finish();
rollback;
