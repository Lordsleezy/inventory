begin;
select plan(3);

select has_table('public', 'dropship_hub_selections', 'dropship_hub_selections exists');
select has_column('public', 'dropship_hub_selections', 'channels', 'channels array');
select has_column('public', 'dropship_hub_selections', 'status', 'status column');

select finish();
rollback;
