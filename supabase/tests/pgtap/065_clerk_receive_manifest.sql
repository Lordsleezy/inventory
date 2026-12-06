begin;
select no_plan();
set constraints all immediate;
alter table auth.users add column if not exists email text;
do $$ declare st uuid; own uuid:=gen_random_uuid(); clerk uuid:=gen_random_uuid(); req uuid:=gen_random_uuid(); mid uuid:=gen_random_uuid(); begin
 insert into auth.users(id) values(own),(clerk);
 insert into public.stores default values returning id into st;
 insert into public.staff(user_id,store_id,display_name,role) values(own,st,'Manifest owner','owner'),(clerk,st,'Manifest clerk','staff');
 insert into public.portal_admins(user_id,store_id) values(own,st);
 perform public.seed_store_settings(st, 'Clerk manifest');
 perform public.pgtap_sync_owner_portal_admins(st);
 perform set_config('clerk_manifest.store',st::text,true); -- pragma: allowlist secret
 perform set_config('clerk_manifest.owner',own::text,true); -- pragma: allowlist secret
 perform set_config('clerk_manifest.clerk',clerk::text,true); -- pragma: allowlist secret
 perform set_config('clerk_manifest.request',req::text,true); -- pragma: allowlist secret
 perform set_config('clerk_manifest.photo',st::text||'/receive/'||clerk::text||'/'||req::text||'/actual.jpg',true); -- pragma: allowlist secret
 insert into storage.objects(bucket_id,name) values('unit-photos',current_setting('clerk_manifest.photo'));
 insert into public.store_manifests(id,store_id,name,manifest_on,item_count,count_source,storage_path,content_type,file_size,created_by)
  values(mid,st,'Belkin lot',current_date,1,'manual',st::text||'/belkin.csv','text/csv',10,own);
 insert into public.manifest_lines(manifest_id,line_number,upc_raw,qty,unit_retail_cents,condition)
  values(mid,1,'0745883962747',1,2799,'NEW');
 perform set_config('clerk_manifest.manifest',mid::text,true); -- pragma: allowlist secret
end $$;
select set_config('request.jwt.claim.role','authenticated',true); -- pragma: allowlist secret
select set_config('request.jwt.claim.sub',current_setting('clerk_manifest.clerk'),true); -- pragma: allowlist secret
-- Phone Costco/MIR cards set receive.manifest_id; clerks must be able to Save that extras.manifest.
select lives_ok($q$select public.receive_commit(
  current_setting('clerk_manifest.request')::uuid,
  '{"p_title":"Belkin Stage Powergrip","p_brand":"Belkin","p_condition":"Used - Good","p_ask_cents":2799,"p_upc":"0745883962747"}',
  array[current_setting('clerk_manifest.photo')],
  jsonb_build_object('manifest', current_setting('clerk_manifest.manifest'), 'channels', '[]'::jsonb, 'enrichment', '{}'::jsonb)
)$q$,'clerk can save a Costco/MIR matched item with extras.manifest set');
select is(
  (select manifest_id::text from public.units where store_id=current_setting('clerk_manifest.store')::uuid and upc='0745883962747'),
  current_setting('clerk_manifest.manifest'),
  'clerk receive keeps the identified store manifest on the unit'
);
select set_config('clerk_manifest.blocked',gen_random_uuid()::text,true); -- pragma: allowlist secret
select set_config('clerk_manifest.blocked_photo',current_setting('clerk_manifest.store')||'/receive/'||current_setting('clerk_manifest.clerk')||'/'||current_setting('clerk_manifest.blocked')||'/actual.jpg',true); -- pragma: allowlist secret
insert into storage.objects(bucket_id,name) values('unit-photos',current_setting('clerk_manifest.blocked_photo'));
select throws_ok($q$select public.receive_commit(
  current_setting('clerk_manifest.blocked')::uuid,
  '{"p_title":"Blocked channel","p_upc":"0745883962747"}',
  array[current_setting('clerk_manifest.blocked_photo')],
  '{"channels":["ebay"],"manifest":null}'
)$q$,'42501','admin_options_forbidden','clerk still cannot enable marketplace channels');
select * from finish();
rollback;
