-- A stock photo that does not match the real unit photo keeps the item out of Ready to list.
-- The vision check writes listing_specs.photo_match. Until that check says match, the item is not ready.

begin;

create or replace function public.unit_listing_gaps(u public.units)
returns text[] language sql stable set search_path=public as $$
  with f as (
    select public.unit_not_for_sale(u.listing_specs)
        or coalesce(u.condition, '') ~* '^\s*(defective|scratch)' as nfs,
      public.floor_unit_ebay_gaps(u.store_id,u.sku) as eg,
      exists(select 1 from public.unit_channel_categories c where c.store_id=u.store_id
        and c.sku=u.sku and c.channel='ebay' and c.category_id is not null and c.enabled) as has_category,
      exists(select 1 from public.unit_channel_selections s where s.store_id=u.store_id
        and s.sku=u.sku and s.channel='ebay' and s.selected) as ebay_selected,
      exists(select 1 from public.unit_channel_selections s where s.store_id=u.store_id
        and s.sku=u.sku and s.channel in ('ebay','amazon','tiktok') and s.selected) as any_channel_selected,
      exists(select 1 from public.photos p where p.store_id=u.store_id and p.sku=u.sku and p.source='stock') as has_stock_photo,
      exists(select 1 from public.photos p where p.store_id=u.store_id and p.sku=u.sku and coalesce(p.source,'') <> 'stock') as has_real_photo
  )
  select case when public.unit_dns(u.listing_specs) then '{}'::text[] else array_remove(array[
    case when not (f.nfs and nullif(btrim(coalesce(u.title,'')),'') is not null)
      and (nullif(btrim(coalesce(u.brand,'')),'') is null
      or u.brand ~* '^(generic|unknown|n/?a|does not apply)$') then 'brand' end,
    case when not f.nfs and f.ebay_selected and not f.has_category
      and nullif(btrim(coalesce(u.category,'')),'') is null
      and nullif(btrim(coalesce(u.ebay_category,'')),'') is null
      and nullif(btrim(coalesce(u.listing_specs->>'ebay_category_id','')),'') is null then 'category' end,
    case when not f.nfs and f.ebay_selected and 'category'=any(f.eg) and f.has_category then 'category_review' end,
    case when not f.nfs and f.ebay_selected and 'specifics'=any(f.eg) then 'specifics' end,
    case when not f.nfs and f.any_channel_selected and (coalesce(u.package_weight_lb,0)<=0
      or coalesce(u.package_length_in,0)<=0 or coalesce(u.package_width_in,0)<=0
      or coalesce(u.package_height_in,0)<=0) then 'spec' end,
    case when not f.nfs and not public.floor_valid_upc(u.upc) and exists(
      select 1 from public.unit_channel_selections s where s.store_id=u.store_id and s.sku=u.sku
        and s.selected and s.channel in ('amazon','tiktok')) then 'upc' end,
    case when not f.nfs and not exists(select 1 from public.photos p where p.store_id=u.store_id and p.sku=u.sku) then 'photo' end,
    case when not f.nfs and f.has_stock_photo and f.has_real_photo
      and coalesce(u.listing_specs->'photo_match'->>'status','') <> 'match' then 'photo_match' end,
    case when not f.nfs and u.ask_cents is null then 'price' end,
    case when not f.nfs and nullif(btrim(coalesce(u.title,'')),'') is null then 'title' end,
    case when not f.nfs and nullif(btrim(coalesce(u.condition,'')),'') is null then 'condition' end,
    case when not f.nfs and nullif(btrim(coalesce(u.model,'')),'') is null then 'model' end,
    case when not f.nfs and nullif(btrim(coalesce(u.listing_body,'')),'') is null then 'description' end,
    case when not f.nfs and f.ebay_selected and u.listing_specs->>'ebay_review_reason' in
      ('review_hygiene','review_supplement','review_quantity','review_contents','review_bundle',
       'review_stove','review_product','review_condition','review_cosmetic') then u.listing_specs->>'ebay_review_reason' end
  ],null) end from f;
$$;
revoke all on function public.unit_listing_gaps(public.units) from public, anon, authenticated;

create or replace function public.unit_is_unfinished(p_gaps text[])
returns boolean language sql immutable set search_path=public as $$
  select coalesce(p_gaps,'{}') && array[
    'photo','photo_match','price','brand','condition','category','category_review','upc','model','title','description','specifics',
    'review_hygiene','review_supplement','review_quantity','review_contents','review_bundle',
    'review_stove','review_product','review_condition','review_cosmetic'
  ];
$$;

create or replace function public.photos_clear_photo_match()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  target_store uuid := coalesce(new.store_id, old.store_id);
  target_sku text := coalesce(new.sku, old.sku);
begin
  update public.units
     set listing_specs = coalesce(listing_specs, '{}'::jsonb) - 'photo_match'
   where store_id = target_store
     and sku = target_sku
     and listing_specs ? 'photo_match';
  return coalesce(new, old);
end;
$$;

drop trigger if exists photos_clear_photo_match on public.photos;
create trigger photos_clear_photo_match
after insert or update or delete on public.photos
for each row execute function public.photos_clear_photo_match();

commit;
