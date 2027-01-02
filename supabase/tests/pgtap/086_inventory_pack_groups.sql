-- Pack SKUs share the parent stock. Ready to list counts items/groups that still need a listing.
begin;
select no_plan();
do $$ declare s uuid; owner_id uuid:=gen_random_uuid(); begin
 insert into auth.users(id) values(owner_id);
 insert into public.stores default values returning id into s;
 insert into public.staff(user_id,store_id,display_name,role) values(owner_id,s,'Owner','owner');
 perform public.seed_store_settings(s, 'Pack groups');
 perform public.pgtap_sync_owner_portal_admins(s);
 insert into public.sku_ledger(sku,store_id,issued_at) select x,s,now() from unnest(array['96001','96002','96003','96004','96005','96006','96007']) x;
 insert into public.units(sku,store_id,title,brand,model,category,condition,state,qty_on_hand,ask_cents,listing_body,package_weight_lb,package_length_in,package_width_in,package_height_in,listing_specs,received_at,updated_at)
 select x.sku,s,x.title,'Acme','Pack item','Blenders','New','available',x.qty,2500,'Pack stock',2,10,8,6,x.specs,now(),now()
 from (values
  ('96001','Listed parent',12,'{}'::jsonb),
  ('96002','Pack of 3',4,'{"parent_sku":"96001","pack_of":3,"variation_label":"Pack of 3"}'::jsonb),
  ('96003','Unlisted parent',6,'{}'::jsonb),
  ('96004','Unlisted pack',2,'{"parent_sku":"96003","pack_of":3,"variation_label":"Pack of 3"}'::jsonb),
  ('96005','Ready single',1,'{}'::jsonb),
  ('96006','Grouped ready',1,'{}'::jsonb),
  ('96007','Grouped ready twin',1,'{}'::jsonb)
 ) x(sku,title,qty,specs);
 insert into public.photos(store_id,sku,path) select s,x,'p/'||x||'.jpg' from unnest(array['96001','96001-3','96003','96003-3','96005','96006','96007']) x;
 insert into public.channel_taxonomy(channel,category_id,parent_id,path,leaf,active,version,fingerprint,fetched_at,fields_fetched_at,fields_version,required_fields)
 values('ebay','99001',null,'Test > Leaf',true,true,'v1','fp',now(),now(),'fv','[]') on conflict(channel,category_id) do nothing;
 insert into public.unit_channel_categories(store_id,sku,channel,category_id,enabled,source,validated_version)
 select s,x,'ebay','99001',true,'manual','fp:fv' from unnest(array['96001','96001-3','96003','96003-3','96005','96006','96007']) x
 on conflict(store_id,sku,channel) do update set category_id='99001',validated_version='fp:fv',review_reason=null;
 insert into public.listings(store_id,sku,channel,status,listing_id) values(s,'96001','ebay','listed','pack-parent-live');
 insert into public.receive_groups(id,store_id,actor_id) values (gen_random_uuid(), s, owner_id);
 insert into public.receive_group_members(group_id,store_id,sku)
 select g.id,s,x from public.receive_groups g cross join unnest(array['96006','96007']) x where g.store_id=s;
 perform set_config('pack.owner',owner_id::text,true);
end $$;
select set_config('request.jwt.claim.sub',current_setting('pack.owner'),true);
select set_config('request.jwt.claim.role','authenticated',true);
select is((select public.unit_inventory_bucket(u) from public.units u where sku='96001'),'listed','listed parent stays listed');
select is((select public.unit_inventory_bucket(u) from public.units u where sku='96001-3'),'listed','pack of a listed parent is recognized as listed');
select is((select public.unit_inventory_bucket(u) from public.units u where sku='96003'),'not_listed','unlisted parent stays ready');
select is((public.inventory_totals()->>'total')::int, 21, 'pack qty is not added on top of parent stock');
select is((public.inventory_totals()->>'listed')::int, 1, 'listed count stays the parent stock SKU');
select is((public.inventory_totals()->>'listed_pieces')::int, 12, 'listed pieces stay the parent quantity');
select is((public.inventory_totals()->>'not_listed')::int, 9, 'ready pieces are parent and single stock only');
select is((public.inventory_totals()->>'not_listed_skus')::int, 4, 'ready SKUs exclude pack rows');
select is((public.inventory_totals()->>'not_listed_groups')::int, 4, 'ready count is each ready SKU, including both units in a receive pair');
select is((public.inventory_totals()->>'defective_skus')::int, 0, 'pack fixture has no defective SKUs');
select is((public.inventory_totals()->>'not_listed_packs')::int, 1, 'ready packs count the unlisted parent pack');
select is((public.inventory_totals()->>'total_skus')::int, 7, 'total SKUs count stock rows and pack rows');
select is(public.inventory_totals()->>'listed_pieces','12','balance still uses listed pieces');
select ok(
  (public.inventory_totals()->>'listed_pieces')::int
  + (public.inventory_totals()->>'not_listed')::int
  + (public.inventory_totals()->>'not_ready')::int
  + (public.inventory_totals()->>'dns')::int
  + (public.inventory_totals()->>'never_list')::int
  + (public.inventory_totals()->>'defective')::int
  = (public.inventory_totals()->>'total')::int,
  'pack rows do not break the inventory balance');
select is(public.receive_inventory_list('','inventory_not_listed',false,'sku',0,100,'all')->'totals'->>'piece_count',
  public.inventory_totals()->>'not_listed', 'ready list pieces match the card');
select is(public.receive_inventory_list('','inventory_not_listed',false,'sku',0,100,'all')->'totals'->>'row_count',
  public.inventory_totals()->>'not_listed_skus', 'ready list rows match the ready SKU count');
select ok(not exists(
  select 1 from jsonb_array_elements(public.receive_inventory_list('','inventory_not_listed',false,'sku',0,100,'all')->'items') i
  where i->>'sku' in ('96001-3','96003-3','96002','96004')
), 'ready list hides pack SKUs');
select ok(exists(
  select 1 from jsonb_array_elements(public.receive_inventory_list('96001-3','all',false,'sku',0,100,'all')->'items') i
  where i->>'sku'='96001-3'
), 'SKU search still finds a pack row');
select is(public.receive_inventory_list('','inventory_total',false,'sku',0,100,'all')->'totals'->>'piece_count',
  public.inventory_totals()->>'total', 'total list pieces match inventory');
select is(public.portal_inventory_list('','inventory_not_listed',false,'sku',0,100)->'totals'->>'piece_count',
  public.inventory_totals()->>'not_listed', 'admin ready list matches ready pieces');
insert into public.listings(store_id,sku,channel,status,listing_id)
select store_id,'96003-3','ebay','listed','pack-child-live' from public.units where sku='96003-3';
select is((select public.unit_inventory_bucket(u) from public.units u where sku='96003'),'listed','parent is listed when its pack SKU is live on eBay');
select is((public.inventory_totals()->>'not_listed_groups')::int, 3, 'listing the pack removes that parent SKU from ready');
select is((public.inventory_totals()->>'not_listed_skus')::int, 3, 'listing the pack leaves the other ready SKUs');
select is((public.inventory_totals()->>'not_listed_packs')::int, 0, 'listing the pack removes that pack from ready');
select * from finish();
rollback;
