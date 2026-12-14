-- Editable listing draft on hub selections (title, sell, description, …).
-- Staged before publish; never creates DS- SKUs by itself.
begin;

alter table public.dropship_hub_selections
  add column if not exists draft jsonb not null default '{}'::jsonb;

comment on column public.dropship_hub_selections.draft is
  'Listing overrides from Review & stage: title, description, sell_cents, condition, category, brand, returns_note.';

commit;
