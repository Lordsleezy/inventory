-- Pack-family listing checks ran as nested lookups for every inventory row.
-- Ready to list and Listed then hit the statement timeout. Index the parent
-- SKU and resolve a family from the unit row already in hand.

begin;

create index if not exists units_pack_parent_sku_idx
  on public.units (store_id, (nullif(btrim(listing_specs->>'parent_sku'), '')))
  where nullif(btrim(listing_specs->>'parent_sku'), '') is not null;

create or replace function public.unit_pack_parent_sku(p_store uuid, p_sku text)
returns text
language sql
stable
set search_path = public
as $$
  select nullif(btrim(u.listing_specs->>'parent_sku'), '')
    from public.units u
   where u.store_id = p_store
     and u.sku = p_sku
     and nullif(btrim(u.listing_specs->>'parent_sku'), '') is not null
     and exists (
       select 1 from public.units p
        where p.store_id = p_store
          and p.sku = nullif(btrim(u.listing_specs->>'parent_sku'), '')
     );
$$;

create or replace function public.unit_family_ebay_listed(p_store uuid, p_sku text)
returns boolean
language sql
stable
set search_path = public
as $$
  with family as (
    select coalesce(
      (
        select nullif(btrim(u.listing_specs->>'parent_sku'), '')
          from public.units u
         where u.store_id = p_store
           and u.sku = p_sku
           and exists (
             select 1 from public.units p
              where p.store_id = p_store
                and p.sku = nullif(btrim(u.listing_specs->>'parent_sku'), '')
           )
      ),
      p_sku
    ) as parent_sku
  )
  select exists (
           select 1
             from public.listings l
            where l.store_id = p_store
              and l.sku = family.parent_sku
              and l.channel = 'ebay'
              and l.status = 'listed'
              and nullif(btrim(l.listing_id), '') is not null
              and (
                l.ebay_account_id is null
                or exists (
                  select 1 from public.ebay_accounts a
                   where a.id = l.ebay_account_id
                     and a.store_id = p_store
                     and a.role = 'selling'
                )
              )
         )
      or exists (
        select 1
          from public.units c
          join public.listings l
            on l.store_id = c.store_id
           and l.sku = c.sku
           and l.channel = 'ebay'
           and l.status = 'listed'
           and nullif(btrim(l.listing_id), '') is not null
         where c.store_id = p_store
           and nullif(btrim(c.listing_specs->>'parent_sku'), '') = family.parent_sku
           and (
             l.ebay_account_id is null
             or exists (
               select 1 from public.ebay_accounts a
                where a.id = l.ebay_account_id
                  and a.store_id = p_store
                  and a.role = 'selling'
             )
           )
      )
    from family;
$$;

create or replace function public.unit_inventory_bucket(u public.units)
returns text
language sql
stable
set search_path = public
as $$
  select case
    when u.state not in ('available', 'reserved', 'repair') then null
    when public.unit_dns(u.listing_specs) then 'dns'
    when public.unit_is_defective(u.listing_specs, u.condition) then 'defective'
    when public.unit_family_ebay_listed(u.store_id, u.sku) then 'listed'
    when u.ebay_never_list
      or public.floor_unit_never_list_reason(u.store_id, u.sku, 'ebay') is not null then 'never_list'
    when public.unit_is_unfinished(public.unit_listing_gaps(u)) then 'not_ready'
    else 'not_listed'
  end;
$$;

commit;
