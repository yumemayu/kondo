-- こんど gateway v2: Supabase Auth (email OTP) support, 2026-12-04.
--
-- Backward compatible: the legacy payload `session` credential keeps
-- working exactly as before. Additionally, when the RPC is called with a
-- Supabase Auth user JWT as the Bearer token, the member linked to that
-- Auth user (members.auth_user_id) is resolved and used whenever no
-- legacy session member matches. An Auth user with no linked member gets
-- no family data.
--
-- New actions:
--   linkAccount  - requires BOTH a valid legacy session and a valid JWT;
--                  links the session's member to the JWT's Auth user.
--   acceptInvite - requires a JWT; an authenticated-but-unlinked user
--                  presenting a valid invite code joins as a new member
--                  linked to their Auth user (same invite semantics as
--                  the legacy `join`: 24h single-use digest, name rules,
--                  member limit). The new row gets an unguessable random
--                  token_hash nobody knows, so the legacy path stays
--                  inert for that member until/unless a transfer happens.
--
-- Snapshot gains: supportsAuthLink, authLinked, authEmail, and (owner
-- only) memberLinks [{name, owner, linked, email}].

begin;

alter table kondo_family_trial.members
  add column if not exists auth_user_id uuid unique,
  add column if not exists email text;

do $$
begin
  begin
    alter table kondo_family_trial.members
      add constraint members_auth_user_fk
      foreign key (auth_user_id) references auth.users(id) on delete set null;
  exception when others then
    raise notice 'members_auth_user_fk not added: %', sqlerrm;
  end;
end $$;

create or replace function kondo_family_trial.snapshot(member kondo_family_trial.members)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'memberId', member.id, 'owner', member.owner,
    'supportsMemberNames', true, 'supportsCardDeletion', true,
    'supportsExpandedOutingCategories', true, 'supportsArtActivityCategories', true,
    'supportsCardLanguages', true, 'supportsCardGallery', true, 'supportsOutingPlace', true,
    'supportsWantComments', true, 'supportsMemberTransfer', true, 'supportsOutingPoints', true,
    'supportsMonthlyPlans', true, 'supportsWishlistPoints', true, 'supportsOutingEndDates', true,
    'supportsPrivateImages', true,
    'supportsAuthLink', true,
    'authLinked', member.auth_user_id is not null,
    'authEmail', coalesce(member.email, ''),
    'memberLinks', case when member.owner then
      coalesce((select jsonb_agg(jsonb_build_object(
        'name', m.name, 'owner', m.owner,
        'linked', m.auth_user_id is not null,
        'email', coalesce(m.email, '')) order by m.id)
        from kondo_family_trial.members m), '[]')
      else null end,
    'entries', coalesce((select jsonb_agg(item order by id) from kondo_family_trial.cards), '[]'),
    'plans', coalesce((select jsonb_object_agg(month,plan) from kondo_family_trial.plans), '{}'),
    'memberNames', coalesce((select jsonb_agg(name order by id) from kondo_family_trial.members where name <> ''), '[]')
  )
$$;

create or replace function public.kondo_family_trial_request(request jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  action text := request->>'action';
  session_token text := request->>'session';
  session_hash text;
  session_valid boolean := false;
  member kondo_family_trial.members%rowtype;
  session_member kondo_family_trial.members%rowtype;
  jwt_member kondo_family_trial.members%rowtype;
  jwt_claims jsonb;
  jwt_uid uuid;
  jwt_email text;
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
  if octet_length(request::text) > (case when action = 'storeImage' then 2800000 else 50000 end) then
    return jsonb_build_object('error','invalid_request');
  end if;
  if action not in ('state','readImage','storeImage') then
    perform pg_advisory_xact_lock(62651923);
  end if;
  -- Credential 1: the legacy session token in the payload (unchanged).
  if coalesce(session_token,'') ~ token_pattern then
    session_valid := true;
    session_hash := encode(sha256(convert_to(session_token,'UTF8')),'hex');
    select * into session_member from kondo_family_trial.members where token_hash = session_hash;
  end if;
  -- Credential 2: a Supabase Auth user JWT, when PostgREST ran the
  -- request as role `authenticated`. Anon-key calls carry no `sub`.
  begin
    jwt_claims := auth.jwt();
  exception when others then
    jwt_claims := null;
  end;
  if jwt_claims is not null and coalesce(jwt_claims->>'sub','') ~ uid_pattern then
    jwt_uid := (jwt_claims->>'sub')::uuid;
    jwt_email := jwt_claims->>'email';
    select * into jwt_member from kondo_family_trial.members where auth_user_id = jwt_uid;
  end if;
  -- The established device session wins; the Auth identity is fallback.
  member := session_member;
  if member.id is null then member := jwt_member; end if;

  if action = 'state' then
    if member.id is null then return '{"memberId":null,"supportsMemberNames":true}'::jsonb; end if;
    return kondo_family_trial.snapshot(member);
  end if;

  if action = 'linkAccount' then
    if session_member.id is null then return '{"error":"invalid_session"}'; end if;
    if jwt_uid is null then return '{"error":"auth_required"}'; end if;
    if jwt_member.id is not null and jwt_member.id <> session_member.id then
      return '{"error":"already_linked"}';
    end if;
    if session_member.auth_user_id is not null and session_member.auth_user_id <> jwt_uid then
      return '{"error":"already_linked"}';
    end if;
    update kondo_family_trial.members
      set auth_user_id = jwt_uid, email = jwt_email
      where id = session_member.id
      returning * into member;
    return kondo_family_trial.snapshot(member);
  end if;

  if action = 'acceptInvite' then
    if jwt_uid is null then return '{"error":"auth_required"}'; end if;
    if jwt_member.id is not null then return kondo_family_trial.snapshot(jwt_member); end if;
    code := request->>'code';
    if coalesce(code,'') !~ token_pattern then return '{"error":"invalid_invite"}'; end if;
    nickname := btrim(coalesce(request->>'name',''));
    if length(nickname) not between 1 and 30 or nickname ~ '[[:cntrl:]]' then return '{"error":"invalid_name"}'; end if;
    if (select count(*) from kondo_family_trial.members) >= 30 then return '{"error":"member_limit"}'; end if;
    code_hash := encode(sha256(convert_to(code,'UTF8')),'hex');
    delete from kondo_family_trial.invites i where i.digest = code_hash and expires > now();
    if not found then return '{"error":"invalid_invite"}'; end if;
    code := replace(gen_random_uuid()::text || gen_random_uuid()::text,'-','');
    code_hash := encode(sha256(convert_to(code,'UTF8')),'hex');
    insert into kondo_family_trial.members(token_hash,name,auth_user_id,email)
    values(code_hash,nickname,jwt_uid,jwt_email) returning * into member;
    return kondo_family_trial.snapshot(member);
  end if;

  if action in ('create','join','acceptTransfer') then
    if not session_valid then return '{"error":"invalid_session"}'; end if;
    member := session_member;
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

  if member.id is null then
    if not session_valid and jwt_uid is null then return '{"error":"invalid_session"}'; end if;
    return '{"error":"membership_required"}';
  end if;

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

  if action = 'shareCard' then
    code := request->>'id';
    if coalesce(code,'') !~ uid_pattern then return '{"error":"invalid_card"}'; end if;
    card_id := code::uuid;
    if not exists(select from kondo_family_trial.cards where id = card_id) then
      return '{"error":"not_found"}';
    end if;
    code := replace(gen_random_uuid()::text || gen_random_uuid()::text,'-','');
    code_hash := encode(sha256(convert_to(code,'UTF8')),'hex');
    insert into kondo_family_trial.share_tokens(token_hash,card_id) values(code_hash,card_id);
    return jsonb_build_object('token',code);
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

revoke all on function public.kondo_family_trial_request(jsonb) from public;
grant execute on function public.kondo_family_trial_request(jsonb) to anon, authenticated;
commit;
