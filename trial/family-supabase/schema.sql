begin;
create schema if not exists kondo_family_trial;
revoke all on schema kondo_family_trial from public, anon, authenticated;

create table kondo_family_trial.setup (digest text primary key);
create table kondo_family_trial.members (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  owner boolean not null default false,
  name text not null default '',
  transfer_hash text unique,
  transfer_until timestamptz
);
create unique index one_trial_owner on kondo_family_trial.members (owner) where owner;
create table kondo_family_trial.invites (digest text primary key, expires timestamptz not null);
create table kondo_family_trial.cards (id uuid primary key, item jsonb not null);
create table kondo_family_trial.plans (month text primary key, plan jsonb not null);
create table kondo_family_trial.images (id uuid primary key, mime text not null, content bytea not null);

create function kondo_family_trial.snapshot(member kondo_family_trial.members)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'memberId', member.id, 'owner', member.owner,
    'supportsMemberNames', true, 'supportsCardDeletion', true,
    'supportsExpandedOutingCategories', true, 'supportsArtActivityCategories', true,
    'supportsCardLanguages', true, 'supportsCardGallery', true, 'supportsOutingPlace', true,
    'supportsWantComments', true, 'supportsMemberTransfer', true, 'supportsOutingPoints', true,
    'supportsMonthlyPlans', true, 'supportsWishlistPoints', true, 'supportsOutingEndDates', true,
    'supportsPrivateImages', true,
    'entries', coalesce((select jsonb_agg(item order by id) from kondo_family_trial.cards), '[]'),
    'plans', coalesce((select jsonb_object_agg(month,plan) from kondo_family_trial.plans), '{}'),
    'memberNames', coalesce((select jsonb_agg(name order by id) from kondo_family_trial.members where name <> ''), '[]')
  )
$$;

create function public.kondo_family_trial_request(request jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  action text := request->>'action';
  session_token text := request->>'session';
  session_hash text;
  member kondo_family_trial.members%rowtype;
  photo kondo_family_trial.images%rowtype;
  code text;
  code_hash text;
  card_id uuid;
  item jsonb;
  previous jsonb;
  votes jsonb;
  comments jsonb;
  commentary text;
  nickname text;
  month_key text;
  current_version integer;
  uid_pattern constant text := '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$';
  token_pattern constant text := '^[a-f0-9]{64}$';
begin
  if jsonb_typeof(request) is distinct from 'object' or action is null then
    return jsonb_build_object('error','invalid_request');
  end if;
  if coalesce(session_token,'') !~ token_pattern then
    if action = 'state' then return '{"memberId":null,"supportsMemberNames":true}'::jsonb; end if;
    return jsonb_build_object('error','invalid_session');
  end if;
  if octet_length(request::text) > (case when action = 'storeImage' then 2800000 else 50000 end) then
    return jsonb_build_object('error','invalid_request');
  end if;
  if action not in ('state','readImage','storeImage') then
    perform pg_advisory_xact_lock(62651923);
  end if;
  session_hash := encode(sha256(convert_to(session_token,'UTF8')),'hex');
  select * into member from kondo_family_trial.members where token_hash = session_hash;
  if action = 'state' then
    if member.id is null then return '{"memberId":null,"supportsMemberNames":true}'::jsonb; end if;
    return kondo_family_trial.snapshot(member);
  end if;
  if action in ('create','join','acceptTransfer') then
    if member.id is not null then
      if action = 'join' or (action = 'create' and member.owner) then
        return kondo_family_trial.snapshot(member);
      end if;
      return jsonb_build_object('error',case when action = 'acceptTransfer' then 'transfer_target_joined' else 'already_joined' end);
    end if;
    code := case when action = 'create' then request->>'setupCode' else request->>'code' end;
    if coalesce(code,'') !~ token_pattern then
      return jsonb_build_object('error',case action when 'create' then 'invalid_setup' when 'join' then 'invalid_invite' else 'invalid_transfer' end);
    end if;
    code_hash := encode(sha256(convert_to(code,'UTF8')),'hex');
    if action = 'create' then
      if exists(select from kondo_family_trial.members where owner) then return '{"error":"already_joined"}'; end if;
      delete from kondo_family_trial.setup s where s.digest = code_hash;
      if not found then return '{"error":"invalid_setup"}'; end if;
      insert into kondo_family_trial.members(token_hash,owner) values(session_hash,true) returning * into member;
    elsif action = 'join' then
      nickname := btrim(coalesce(request->>'name',''));
      if length(nickname) not between 1 and 30 or nickname ~ '[[:cntrl:]]' then return '{"error":"invalid_name"}'; end if;
      if (select count(*) from kondo_family_trial.members) >= 30 then return '{"error":"member_limit"}'; end if;
      delete from kondo_family_trial.invites i where i.digest = code_hash and expires > now();
      if not found then return '{"error":"invalid_invite"}'; end if;
      insert into kondo_family_trial.members(token_hash,name) values(session_hash,nickname) returning * into member;
    else
      update kondo_family_trial.members set token_hash = session_hash, transfer_hash = null, transfer_until = null
      where transfer_hash = code_hash and transfer_until > now()
      returning * into member;
      if not found then return '{"error":"invalid_transfer"}'; end if;
    end if;
    return kondo_family_trial.snapshot(member);
  end if;
  if member.id is null then return '{"error":"membership_required"}'; end if;

  if action in ('invite','makeTransfer') then
    code := replace(gen_random_uuid()::text || gen_random_uuid()::text,'-','');
    code_hash := encode(sha256(convert_to(code,'UTF8')),'hex');
    if action = 'invite' then
      if not member.owner then return '{"error":"owner_required"}'; end if;
      delete from kondo_family_trial.invites where expires <= now();
      if (select count(*) from kondo_family_trial.invites) >= 20 then return '{"error":"too_many_invites"}'; end if;
      insert into kondo_family_trial.invites values(code_hash,now() + interval '24 hours');
    else
      update kondo_family_trial.members set transfer_hash = code_hash, transfer_until = now() + interval '10 minutes'
      where id = member.id;
    end if;
    return jsonb_build_object('code',code);
  end if;

  if action = 'storeImage' then
    if coalesce(request->>'data','') !~ '^[A-Za-z0-9+/]+={0,2}$' or length(request->>'data') > 2796204 then
      return '{"error":"image_size"}';
    end if;
    photo.content := decode(request->>'data','base64');
    if octet_length(photo.content) > 2097152 then return '{"error":"image_size"}'; end if;
    photo.mime := case
      when substring(photo.content from 1 for 8) = decode('89504e470d0a1a0a','hex') then 'image/png'
      when substring(photo.content from 1 for 3) = decode('ffd8ff','hex') then 'image/jpeg'
      when substring(photo.content from 1 for 4) = convert_to('RIFF','UTF8') and
        substring(photo.content from 9 for 4) = convert_to('WEBP','UTF8') then 'image/webp'
    end;
    if photo.mime is null then return '{"error":"image_type"}'; end if;
    perform pg_advisory_xact_lock(62651923);
    if (select count(*) from kondo_family_trial.images) >= 50 then return '{"error":"image_upload_failed"}'; end if;
    photo.id := gen_random_uuid();
    insert into kondo_family_trial.images values(photo.id,photo.mime,photo.content);
    return jsonb_build_object('reference','https://kondo-storage.invalid/' || photo.id ||
      case photo.mime when 'image/png' then '.png' when 'image/jpeg' then '.jpg' else '.webp' end);
  elsif action = 'readImage' then
    code := split_part(coalesce(request->>'path',''),'.',1);
    if code !~ uid_pattern then return '{"error":"invalid_image_path"}'; end if;
    select * into photo from kondo_family_trial.images where id = code::uuid;
    if not found then return '{"error":"image_read_failed"}'; end if;
    return jsonb_build_object('url','data:' || photo.mime || ';base64,' || replace(encode(photo.content,'base64'),chr(10),''));
  end if;

  if action = 'savePlan' then
    month_key := request->>'month';
    if coalesce(month_key,'') !~ '^\d{4}-(0[1-9]|1[0-2])$'
      or jsonb_typeof(request->'slots') is distinct from 'object'
      or jsonb_typeof(request->'version') is distinct from 'number' then
      return '{"error":"invalid_plan"}';
    end if;
    select plan into previous from kondo_family_trial.plans where month = month_key;
    current_version := coalesce((previous->>'version')::integer,0);
    if request->'version' <> to_jsonb(current_version) then return '{"error":"card_changed"}'; end if;
    insert into kondo_family_trial.plans(month,plan)
    values(month_key,jsonb_build_object('slots',request->'slots','version',current_version+1))
    on conflict (month) do update set plan = excluded.plan;
    return kondo_family_trial.snapshot(member);
  end if;

  if action not in ('card','vote','deleteCard') then return '{"error":"invalid_request"}'; end if;
  item := request->'item';
  code := case when action = 'card' then item->>'id' else request->>'id' end;
  if coalesce(code,'') !~ uid_pattern then return '{"error":"invalid_card"}'; end if;
  card_id := code::uuid;
  select c.item into previous from kondo_family_trial.cards c where c.id = card_id;
  if action = 'deleteCard' then
    if not member.owner then return '{"error":"owner_required"}'; end if;
    if previous is not null and previous->'version' is distinct from request->'version' then
      return '{"error":"card_changed"}';
    end if;
    delete from kondo_family_trial.cards where id = card_id;
  elsif action = 'vote' then
    if previous is null then return '{"error":"not_found"}'; end if;
    if jsonb_typeof(request->'vote') is distinct from 'boolean' then return '{"error":"invalid_vote"}'; end if;
    votes := coalesce(previous->'votes','[]');
    comments := coalesce(previous->'wantComments','{}');
    if (request->>'vote')::boolean then
      if not (votes ? member.id::text) then
        votes := votes || to_jsonb(member.id::text);
        if previous->>'type' = 'おでかけ' then
          previous := previous || jsonb_build_object('lastWantedAt',now());
        end if;
      end if;
      if previous->>'type' = 'おでかけ' and jsonb_typeof(request->'comment') = 'string' then
        commentary := left(btrim(request->>'comment'),120);
        comments := comments - member.id::text;
        if commentary <> '' then comments := comments || jsonb_build_object(member.id::text,jsonb_build_object('name',member.name,'text',commentary)); end if;
      end if;
    else
      votes := votes - member.id::text;
      comments := comments - member.id::text;
    end if;
    update kondo_family_trial.cards set item = previous || jsonb_build_object('votes',votes,'wantComments',comments) where id = card_id;
  else
    if jsonb_typeof(item) is distinct from 'object' or coalesce(item->>'type','') not in ('おでかけ','ほしいもの','アイディア') then
      return '{"error":"invalid_card"}';
    end if;
    if coalesce(previous->'version','null') is distinct from coalesce(item->'version','null') then
      return '{"error":"card_changed"}';
    end if;
    if previous is null and (select count(*) from kondo_family_trial.cards) >= 500 then return '{"error":"card_limit"}'; end if;
    item := (item - 'lastWantedAt') || jsonb_build_object(
      'version',coalesce((previous->>'version')::integer,0)+1,
      'votes',coalesce(previous->'votes','[]'),'wantComments',coalesce(previous->'wantComments','{}'));
    if previous ? 'lastWantedAt' then item := item || jsonb_build_object('lastWantedAt',previous->'lastWantedAt'); end if;
    insert into kondo_family_trial.cards(id,item) values(card_id,item)
    on conflict (id) do update set item = excluded.item;
  end if;
  return kondo_family_trial.snapshot(member);
exception when data_exception then
  return '{"error":"invalid_request"}';
end;
$$;

revoke all on function public.kondo_family_trial_request(jsonb) from public, anon, authenticated;
grant execute on function public.kondo_family_trial_request(jsonb) to anon, authenticated;
commit;
