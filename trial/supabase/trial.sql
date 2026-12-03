-- Run in a dedicated Kondo test project. No production rows are imported.
begin;
create table public.kondo_trial_members (
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table public.kondo_trial_cards (
  id text primary key,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  image_path text
);
alter table public.kondo_trial_members enable row level security;
alter table public.kondo_trial_cards enable row level security;
revoke all on public.kondo_trial_members, public.kondo_trial_cards from public, anon, authenticated;
grant select on public.kondo_trial_members, public.kondo_trial_cards to authenticated;
grant update (image_path) on public.kondo_trial_cards to authenticated;

create policy kondo_trial_own_membership on public.kondo_trial_members
for select to authenticated using (user_id = (select auth.uid()));
create policy kondo_trial_read_card on public.kondo_trial_cards
for select to authenticated using (exists (select 1 from public.kondo_trial_members));
create policy kondo_trial_update_image on public.kondo_trial_cards
for update to authenticated using (exists (select 1 from public.kondo_trial_members))
with check (exists (select 1 from public.kondo_trial_members) and
  (image_path is null or image_path ~ '^sample-hotel/[0-9a-f-]+[.](jpeg|png|webp)$'));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('kondo-trial-images','kondo-trial-images',false,5242880,
        array['image/jpeg','image/png','image/webp']);
create policy kondo_trial_read_image on storage.objects
for select to authenticated using (
  bucket_id = 'kondo-trial-images' and exists (select 1 from public.kondo_trial_members)
);
create policy kondo_trial_add_image on storage.objects
for insert to authenticated with check (
  bucket_id = 'kondo-trial-images' and name ~ '^sample-hotel/[0-9a-f-]+[.](jpeg|png|webp)$'
  and exists (select 1 from public.kondo_trial_members)
);
create policy kondo_trial_delete_own_image on storage.objects
for delete to authenticated using (
  bucket_id = 'kondo-trial-images' and owner_id = (select auth.uid())::text
  and exists (select 1 from public.kondo_trial_members)
);

insert into public.kondo_trial_cards (id,payload) values ('sample-hotel',
  '{"title":"サンプルホテル","url":"https://example.com/","type":"おでかけ","visitStatus":"visited","visitedOn":"2026-11-22","votes":["sample-member"]}');
commit;

-- Add a test account only, after creating it in Authentication:
-- insert into public.kondo_trial_members(user_id) values ('TEST_USER_UUID');
