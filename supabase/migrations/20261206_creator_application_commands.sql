begin;

create function public.noor_save_creator(target uuid, changes jsonb)
returns public.creator_profiles language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  admin boolean := public.noor_role() = 'admin';
  profile public.creator_profiles;
  files text[];
  file_path text;
begin
  if actor is null or (target is distinct from actor and not admin) then raise insufficient_privilege; end if;
  if changes ? 'verified' and not admin then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(hashtextextended(target::text, 0));
  select * into profile from public.creator_profiles where user_id = target;
  profile := jsonb_populate_record(profile, changes - array['user_id','portfolio_files']);
  profile.verified := coalesce(profile.verified, false);
  if profile.photo_path is not null and not public.noor_upload_owned(profile.photo_path, target,
    10485760, array['image/jpeg','image/png','image/webp']) then
    raise sqlstate 'PT422' using message = 'Invalid profile photo';
  end if;
  insert into public.creator_profiles values (target, profile.full_name, profile.email, profile.whatsapp,
    profile.location, profile.bio, profile.niche, coalesce(profile.preferred_platforms, '{}'),
    coalesce(profile.rate_card, '{}'), coalesce(profile.portfolio_urls, '{}'), profile.photo_path, profile.verified)
  on conflict (user_id) do update set full_name = excluded.full_name, email = excluded.email,
    whatsapp = excluded.whatsapp, location = excluded.location, bio = excluded.bio, niche = excluded.niche,
    preferred_platforms = excluded.preferred_platforms, rate_card = excluded.rate_card,
    portfolio_urls = excluded.portfolio_urls, photo_path = excluded.photo_path, verified = excluded.verified
  returning * into profile;
  if changes ? 'portfolio_files' then
    if jsonb_typeof(changes->'portfolio_files') <> 'array'
      or jsonb_array_length(changes->'portfolio_files') > 20 then
      raise sqlstate 'PT422' using message = 'Invalid portfolio files';
    end if;
    files := array(select jsonb_array_elements_text(changes->'portfolio_files'));
    delete from public.creator_portfolio_files where user_id = target;
    foreach file_path in array files loop
      if not public.noor_upload_owned(file_path, target, 10485760,
        array['image/jpeg','image/png','image/webp','application/pdf']) then
        raise sqlstate 'PT422' using message = 'Invalid portfolio file';
      end if;
      insert into public.creator_portfolio_files values (target, file_path) on conflict do nothing;
    end loop;
  end if;
  return profile;
end
$$;

create function public.noor_save_social_account(target uuid, account uuid, changes jsonb)
returns public.creator_social_accounts language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  admin boolean := public.noor_role() = 'admin';
  previous public.creator_social_accounts;
  next_account public.creator_social_accounts;
begin
  if actor is null or (target is distinct from actor and not admin) then raise insufficient_privilege; end if;
  if changes ? 'verified' and not admin then raise insufficient_privilege; end if;
  if account is not null then
    select * into previous from public.creator_social_accounts
      where id = account and creator_user_id = target for update;
    if not found then raise sqlstate 'PT404' using message = 'Account not found'; end if;
  end if;
  next_account := jsonb_populate_record(previous, changes - array['id','creator_user_id','retired_at','retire']);
  next_account.username := lower(ltrim(btrim(next_account.username), '@'));
  if not (changes ? 'verified') and
     (next_account.platform, next_account.username, next_account.profile_url)
       is distinct from (previous.platform, previous.username, previous.profile_url) then
    next_account.verified := false;
  end if;
  if changes->'retire' = 'true'::jsonb then next_account.retired_at := now(); end if;
  insert into public.creator_social_accounts
    (id, creator_user_id, platform, username, profile_url, follower_count, engagement_rate, verified, retired_at)
  values (coalesce(account, gen_random_uuid()), target, next_account.platform, next_account.username,
    next_account.profile_url, next_account.follower_count, next_account.engagement_rate,
    coalesce(next_account.verified, false), next_account.retired_at)
  on conflict (id) do update set platform = excluded.platform, username = excluded.username,
    profile_url = excluded.profile_url, follower_count = excluded.follower_count,
    engagement_rate = excluded.engagement_rate, verified = excluded.verified, retired_at = excluded.retired_at
  returning * into next_account;
  return next_account;
end
$$;

create function public.noor_configure_form(campaign text, questions jsonb, options jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare item jsonb;
begin
  if public.noor_role() is distinct from 'admin' then raise insufficient_privilege; end if;
  perform 1 from public.campaign_details where campaign_id = campaign and archived_at is null for update;
  if not found then raise sqlstate 'PT404' using message = 'Campaign not found'; end if;
  if exists (select 1 from public.campaign_applications where campaign_id = campaign) then
    raise sqlstate 'PT409' using message = 'Form configuration is locked after the first application';
  end if;
  if jsonb_typeof(questions) is distinct from 'array' or jsonb_typeof(options) is distinct from 'array'
    or jsonb_array_length(questions) > 50 or jsonb_array_length(options) > 50 then
    raise sqlstate 'PT422' using message = 'Supply questions and deliverable options arrays';
  end if;
  delete from public.campaign_questions where campaign_id = campaign;
  delete from public.campaign_deliverable_options where campaign_id = campaign;
  for item in select value from jsonb_array_elements(questions) loop
    insert into public.campaign_questions
      (campaign_id, title, description, kind, required, options, display_order, max_length, max_bytes, mime_types)
    select campaign, q.title, q.description, q.kind, coalesce(q.required, false),
      coalesce(q.options, '{}'), coalesce(q.display_order, 0), q.max_length, q.max_bytes, q.mime_types
    from jsonb_populate_record(null::public.campaign_questions, item) q;
  end loop;
  for item in select value from jsonb_array_elements(options) loop
    insert into public.campaign_deliverable_options
      (campaign_id, platform, description, quantity, creator_fee, currency, deadline)
    select campaign, o.platform, o.description, o.quantity, o.creator_fee, o.currency, o.deadline
    from jsonb_populate_record(null::public.campaign_deliverable_options, item) o;
  end loop;
end
$$;

revoke all on function public.noor_save_creator(uuid,jsonb),
  public.noor_save_social_account(uuid,uuid,jsonb), public.noor_configure_form(text,jsonb,jsonb) from public, anon;
grant execute on function public.noor_save_creator(uuid,jsonb),
  public.noor_save_social_account(uuid,uuid,jsonb), public.noor_configure_form(text,jsonb,jsonb) to authenticated;

commit;
