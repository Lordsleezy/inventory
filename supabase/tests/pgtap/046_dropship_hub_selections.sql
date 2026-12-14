begin;
select plan(4);

select has_table('public', 'dropship_hub_selections', 'dropship_hub_selections exists');
select has_column('public', 'dropship_hub_selections', 'channels', 'channels array');
select has_column('public', 'dropship_hub_selections', 'status', 'status column');
select has_column('public', 'dropship_hub_selections', 'draft', 'draft jsonb for listing edits');

select finish();
rollback;
