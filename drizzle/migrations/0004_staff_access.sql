-- Staff access management.
--   admin            everything, including managing staff
--   order_manager    all orders: view, move through statuses, cancel
--   catalog_manager  Roots' stock and prices, vendor and listing review
-- New role values are only ever compared as text below, so this file also works when every
-- migration runs in a single transaction (an enum value added in a transaction can't be used
-- as an enum literal until it commits). Written to be safe to re-run.

alter type public.app_role add value if not exists 'order_manager';
alter type public.app_role add value if not exists 'catalog_manager';

create or replace function public.has_any_role(_user_id uuid, _roles text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.user_roles where user_id = _user_id and role::text = any(_roles)
  );
$$;

grant execute on function public.has_any_role(uuid, text[]) to authenticated;

create or replace function public.my_roles()
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(role::text order by role::text), '{}')
  from public.user_roles where user_id = auth.uid();
$$;

grant execute on function public.my_roles() to authenticated;

------------------------------------------------------------------------------
-- Invites, audit log, order history
------------------------------------------------------------------------------
create table if not exists public.staff_invites (
  email text not null,
  role text not null check (role in ('admin', 'order_manager', 'catalog_manager')),
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (email, role)
);
alter table public.staff_invites enable row level security;
grant all on public.staff_invites to service_role;

create table if not exists public.access_log (
  id bigint generated always as identity primary key,
  actor_id uuid references auth.users(id) on delete set null,
  actor_email text,
  action text not null check (action in ('granted', 'revoked', 'invited', 'invite_cancelled', 'invite_accepted', 'claimed')),
  target_email text not null,
  role text not null,
  created_at timestamptz not null default now()
);
alter table public.access_log enable row level security;
grant select on public.access_log to authenticated;
grant all on public.access_log to service_role;

drop policy if exists "Admins read access log" on public.access_log;
create policy "Admins read access log"
  on public.access_log for select to authenticated
  using (public.has_any_role(auth.uid(), array['admin']));

create table if not exists public.order_events (
  id bigint generated always as identity primary key,
  order_id uuid not null references public.orders(id) on delete cascade,
  status text not null,
  changed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.order_events enable row level security;
grant select on public.order_events to authenticated;
grant all on public.order_events to service_role;

drop policy if exists "Customers and order staff read order history" on public.order_events;
create policy "Customers and order staff read order history"
  on public.order_events for select to authenticated
  using (
    public.has_any_role(auth.uid(), array['admin', 'order_manager'])
    or exists (select 1 from public.orders o where o.id = order_id and o.user_id = auth.uid())
  );

alter table public.orders add column if not exists updated_at timestamptz not null default now();

------------------------------------------------------------------------------
-- Access management (admins only)
------------------------------------------------------------------------------
create or replace function public.staff_list()
returns table (user_id uuid, email text, full_name text, roles text[], last_sign_in_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_any_role(auth.uid(), array['admin']) then
    raise exception 'Only admins can see staff access';
  end if;
  return query
    select u.id, u.email::text, coalesce(p.full_name, ''), array_agg(r.role::text order by r.role::text),
           u.last_sign_in_at
    from public.user_roles r
    join auth.users u on u.id = r.user_id
    left join public.profiles p on p.id = u.id
    group by u.id, u.email, p.full_name, u.last_sign_in_at
    order by u.email;
end;
$$;

create or replace function public.staff_invites_list()
returns table (email text, role text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.has_any_role(auth.uid(), array['admin']) then
    raise exception 'Only admins can see invites';
  end if;
  return query select i.email, i.role, i.created_at from public.staff_invites i order by i.created_at desc;
end;
$$;

-- Gives a role to the account with this email, or invites the email if it has no account yet.
create or replace function public.grant_access(p_email text, p_role text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_email text := lower(trim(p_email));
  v_user uuid;
  v_actor_email text := (select email from auth.users where id = auth.uid());
begin
  if not public.has_any_role(auth.uid(), array['admin']) then
    raise exception 'Only admins can manage staff access';
  end if;
  if p_role not in ('admin', 'order_manager', 'catalog_manager') then
    raise exception 'Unknown role';
  end if;
  if v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    raise exception 'Enter a valid email address';
  end if;

  select id into v_user from auth.users where lower(email) = v_email;
  if v_user is not null then
    if public.has_any_role(v_user, array[p_role]) then
      return 'already';
    end if;
    execute 'insert into public.user_roles (user_id, role) values ($1, $2::public.app_role)'
      using v_user, p_role;
    insert into public.access_log (actor_id, actor_email, action, target_email, role)
    values (auth.uid(), v_actor_email, 'granted', v_email, p_role);
    return 'granted';
  end if;

  insert into public.staff_invites (email, role, invited_by)
  values (v_email, p_role, auth.uid())
  on conflict (email, role) do nothing;
  insert into public.access_log (actor_id, actor_email, action, target_email, role)
  values (auth.uid(), v_actor_email, 'invited', v_email, p_role);
  return 'invited';
end;
$$;

create or replace function public.revoke_access(p_user_id uuid, p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target_email text := (select email from auth.users where id = p_user_id);
begin
  if not public.has_any_role(auth.uid(), array['admin']) then
    raise exception 'Only admins can manage staff access';
  end if;
  if p_role = 'admin'
    and (select count(*) from public.user_roles where role::text = 'admin') <= 1
    and public.has_any_role(p_user_id, array['admin']) then
    raise exception 'Roots must always have at least one admin. Make someone else an admin first.';
  end if;
  delete from public.user_roles where user_id = p_user_id and role::text = p_role;
  if found then
    insert into public.access_log (actor_id, actor_email, action, target_email, role)
    values (auth.uid(), (select email from auth.users where id = auth.uid()), 'revoked',
            coalesce(v_target_email, p_user_id::text), p_role);
  end if;
end;
$$;

create or replace function public.cancel_invite(p_email text, p_role text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_any_role(auth.uid(), array['admin']) then
    raise exception 'Only admins can manage staff access';
  end if;
  delete from public.staff_invites where email = lower(trim(p_email)) and role = p_role;
  if found then
    insert into public.access_log (actor_id, actor_email, action, target_email, role)
    values (auth.uid(), (select email from auth.users where id = auth.uid()), 'invite_cancelled',
            lower(trim(p_email)), p_role);
  end if;
end;
$$;

revoke all on function public.staff_list() from public;
revoke all on function public.staff_invites_list() from public;
revoke all on function public.grant_access(text, text) from public;
revoke all on function public.revoke_access(uuid, text) from public;
revoke all on function public.cancel_invite(text, text) from public;
grant execute on function public.staff_list() to authenticated;
grant execute on function public.staff_invites_list() to authenticated;
grant execute on function public.grant_access(text, text) to authenticated;
grant execute on function public.revoke_access(uuid, text) to authenticated;
grant execute on function public.cancel_invite(text, text) to authenticated;

-- New accounts pick up any staff invites for their email.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  uname text := lower(nullif(trim(new.raw_user_meta_data->>'username'), ''));
  inv record;
begin
  if uname is not null and (
    uname !~ '^[a-z0-9_.]{3,20}$'
    or exists (select 1 from public.profiles where username = uname)
  ) then
    uname := null;
  end if;
  insert into public.profiles (id, username, full_name)
  values (
    new.id,
    uname,
    coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', '')
  )
  on conflict (id) do nothing;

  for inv in select * from public.staff_invites where email = lower(new.email) loop
    execute 'insert into public.user_roles (user_id, role) values ($1, $2::public.app_role) on conflict do nothing'
      using new.id, inv.role;
    insert into public.access_log (actor_id, actor_email, action, target_email, role)
    values (inv.invited_by, null, 'invite_accepted', lower(new.email), inv.role);
  end loop;
  delete from public.staff_invites where email = lower(new.email);
  return new;
end;
$$;

------------------------------------------------------------------------------
-- Orders: staff move orders through their statuses; cancelling puts stock back.
------------------------------------------------------------------------------
create or replace function public.set_order_status(p_order_id uuid, p_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_current text;
  v_allowed text[];
begin
  if not public.has_any_role(auth.uid(), array['admin', 'order_manager']) then
    raise exception 'Only order staff can update orders';
  end if;
  select status into v_current from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'Order not found';
  end if;
  v_allowed := case v_current
    when 'placed' then array['confirmed', 'cancelled']
    when 'confirmed' then array['out_for_delivery', 'cancelled']
    when 'out_for_delivery' then array['delivered', 'cancelled']
    else array[]::text[]
  end;
  if not (p_status = any(v_allowed)) then
    raise exception 'An order that is % can''t be marked %', replace(v_current, '_', ' '), replace(p_status, '_', ' ');
  end if;

  if p_status = 'cancelled' then
    perform set_config('roots.trusted_write', 'on', true);
    update public.plants p
      set stock = p.stock + i.quantity
      from public.order_items i
      where i.order_id = p_order_id and i.plant_id = p.id;
    perform set_config('roots.trusted_write', 'off', true);
  end if;

  update public.orders set status = p_status, updated_at = now() where id = p_order_id;
  insert into public.order_events (order_id, status, changed_by) values (p_order_id, p_status, auth.uid());
end;
$$;

revoke all on function public.set_order_status(uuid, text) from public;
grant execute on function public.set_order_status(uuid, text) to authenticated;

-- Orders are read by their customer or by order staff, and only change through set_order_status.
drop policy if exists "Customers see own orders" on public.orders;
create policy "Customers see own orders"
  on public.orders for select to authenticated
  using (auth.uid() = user_id or public.has_any_role(auth.uid(), array['admin', 'order_manager']));

drop policy if exists "Admins update orders" on public.orders;

drop policy if exists "Customers see own order items" on public.order_items;
create policy "Customers see own order items"
  on public.order_items for select to authenticated
  using (exists (
    select 1 from public.orders o
    where o.id = order_id
      and (o.user_id = auth.uid() or public.has_any_role(auth.uid(), array['admin', 'order_manager']))
  ));

------------------------------------------------------------------------------
-- Catalogue and vendors: admins and catalogue managers
------------------------------------------------------------------------------
drop policy if exists "Admins can insert plants" on public.plants;
create policy "Admins can insert plants"
  on public.plants for insert to authenticated
  with check (public.has_any_role(auth.uid(), array['admin', 'catalog_manager']));

drop policy if exists "Admins can update plants" on public.plants;
create policy "Admins can update plants"
  on public.plants for update to authenticated
  using (public.has_any_role(auth.uid(), array['admin', 'catalog_manager']))
  with check (public.has_any_role(auth.uid(), array['admin', 'catalog_manager']));

drop policy if exists "Admins can delete plants" on public.plants;
create policy "Admins can delete plants"
  on public.plants for delete to authenticated
  using (public.has_any_role(auth.uid(), array['admin', 'catalog_manager']));

drop policy if exists "Vendors and admins see listings" on public.plants;
create policy "Vendors and admins see listings"
  on public.plants for select to authenticated
  using (vendor_id = auth.uid() or public.has_any_role(auth.uid(), array['admin', 'catalog_manager']));

drop policy if exists "Vendors read own profile" on public.vendors;
create policy "Vendors read own profile"
  on public.vendors for select to authenticated
  using (auth.uid() = user_id or public.has_any_role(auth.uid(), array['admin', 'catalog_manager']));

drop policy if exists "Vendors update own profile" on public.vendors;
create policy "Vendors update own profile"
  on public.vendors for update to authenticated
  using (auth.uid() = user_id or public.has_any_role(auth.uid(), array['admin', 'catalog_manager']))
  with check (auth.uid() = user_id or public.has_any_role(auth.uid(), array['admin', 'catalog_manager']));

create or replace function public.guard_vendor_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(cardinality(new.service_areas), 0) = 0 then
    new.service_areas := array[new.locality];
  end if;
  if auth.uid() is null or public.has_any_role(auth.uid(), array['admin', 'catalog_manager']) then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.status := 'pending';
    new.review_note := '';
  else
    new.status := case when old.status = 'rejected' then 'pending' else old.status end;
    new.review_note := old.review_note;
  end if;
  return new;
end;
$$;

create or replace function public.guard_plant_listing()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.vendor_id is not null then
    select business_name, service_areas into new.vendor_name, new.service_areas
    from public.vendors where user_id = new.vendor_id;
  end if;
  if auth.uid() is null
    or public.has_any_role(auth.uid(), array['admin', 'catalog_manager'])
    or current_setting('roots.trusted_write', true) = 'on' then
    return new;
  end if;
  if new.vendor_id is distinct from auth.uid() then
    raise exception 'You can only manage your own listings';
  end if;
  new.status := 'pending';
  new.review_note := '';
  new.active := true;
  return new;
end;
$$;

drop policy if exists "Vendors upload own plant photos" on storage.objects;
create policy "Vendors upload own plant photos"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'plant-photos'
    and ((storage.foldername(name))[1] = auth.uid()::text
         or public.has_any_role(auth.uid(), array['admin', 'catalog_manager']))
  );

drop policy if exists "Vendors replace own plant photos" on storage.objects;
create policy "Vendors replace own plant photos"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'plant-photos'
    and ((storage.foldername(name))[1] = auth.uid()::text
         or public.has_any_role(auth.uid(), array['admin', 'catalog_manager']))
  );

drop policy if exists "Vendors delete own plant photos" on storage.objects;
create policy "Vendors delete own plant photos"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'plant-photos'
    and ((storage.foldername(name))[1] = auth.uid()::text
         or public.has_any_role(auth.uid(), array['admin', 'catalog_manager']))
  );
