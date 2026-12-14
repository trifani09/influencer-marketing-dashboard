begin;

alter table public.user_roles drop constraint if exists user_roles_role_check;
alter table public.user_roles add constraint user_roles_role_check
  check (role in ('creator', 'admin', 'superadmin'));

-- Superadmins inherit the admin access checks used by existing policies and RPCs.
create or replace function public.noor_role() returns text
language sql stable security definer set search_path = '' as $$
  select case when auth.uid() is null then null else
    case coalesce((select role from public.user_roles where user_id = auth.uid()), 'creator')
      when 'superadmin' then 'admin'
      else coalesce((select role from public.user_roles where user_id = auth.uid()), 'creator')
    end
  end
$$;

create function public.noor_user_role() returns text
language sql stable security definer set search_path = '' as $$
  select case when auth.uid() is null then null else
    coalesce((select role from public.user_roles where user_id = auth.uid()), 'creator')
  end
$$;

create function public.noor_admin_list_users()
returns table(user_id uuid, email text, full_name text, role text, created_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if public.noor_role() is distinct from 'admin' then raise insufficient_privilege; end if;
  return query
    select u.id, u.email::text, p.full_name,
      coalesce(r.role, 'creator'), u.created_at
    from auth.users u
    left join public.user_roles r on r.user_id = u.id
    left join public.creator_profiles p on p.user_id = u.id
    order by u.created_at desc, u.id;
end
$$;

create function public.noor_admin_set_user_role(target uuid, next_role text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  previous_role text;
begin
  if public.noor_role() is distinct from 'admin' then raise insufficient_privilege; end if;
  if next_role is null or next_role not in ('creator', 'admin', 'superadmin') then
    raise sqlstate 'PT422' using message = 'Unsupported user role';
  end if;
  if target is null then raise sqlstate 'PT422' using message = 'User is required'; end if;

  select coalesce(role, 'creator') into actor_role
    from public.user_roles where user_id = actor;
  actor_role := coalesce(actor_role, 'creator');
  select coalesce(role, 'creator') into previous_role
    from public.user_roles where user_id = target;
  previous_role := coalesce(previous_role, 'creator');

  if next_role = 'superadmin' and actor_role <> 'superadmin' then
    perform pg_advisory_xact_lock(hashtextextended('noor-superadmin-bootstrap', 0));
    if target <> actor or exists (select 1 from public.user_roles where role = 'superadmin') then
      raise sqlstate 'PT403' using message = 'Only a superadmin can assign this role';
    end if;
  end if;
  if target = actor and next_role = 'creator' then
    raise sqlstate 'PT403' using message = 'You cannot remove your own admin access';
  end if;
  if previous_role = 'superadmin' and actor_role <> 'superadmin' then
    raise sqlstate 'PT403' using message = 'Only a superadmin can change a superadmin role';
  end if;
  if previous_role = 'superadmin' and next_role <> 'superadmin' and not exists (
    select 1 from public.user_roles where role = 'superadmin' and user_id <> target
  ) then
    raise sqlstate 'PT409' using message = 'At least one superadmin must remain';
  end if;

  insert into public.user_roles(user_id, role) values (target, next_role)
  on conflict (user_id) do update set role = excluded.role;
  return next_role;
end
$$;

revoke all on function public.noor_user_role() from public;
revoke all on function public.noor_admin_list_users() from public;
revoke all on function public.noor_admin_set_user_role(uuid, text) from public;
grant execute on function public.noor_user_role() to authenticated;
grant execute on function public.noor_admin_list_users() to authenticated;
grant execute on function public.noor_admin_set_user_role(uuid, text) to authenticated;

commit;
