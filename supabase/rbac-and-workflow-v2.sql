-- Run this once in the Supabase SQL Editor after all existing SQL files.
-- Implements department-based RBAC (HR, Manufacturing, Marketing), 3-step Purchase Orders,
-- Job Card sheet & BOM inventory deductions, Process Builder manager assignment,
-- WIP/Finished Goods completion with quantity & rename, WIP procurement without approval,
-- Dispatch cost tracking, and Crumb-style HR attendance.

-- 1. Workspace & Employee helper functions ------------------------------------------------

create or replace function public.current_employee_record(target_organization_id uuid)
returns public.employees
language sql
security definer
set search_path = public
stable
as $$
  select e.*
  from public.employees e
  join auth.users u on u.id = auth.uid()
  where e.organization_id = target_organization_id
    and lower(e.email) = lower(u.email)
    and e.login_status <> 'disabled'
  order by e.created_at desc
  limit 1;
$$;

create or replace function public.ensure_current_user_workspace()
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace_id uuid;
  workspace_name text;
  invited_role text;
  user_email text;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;

  select organization_id into workspace_id
  from public.organization_members
  where user_id = auth.uid()
  limit 1;

  if workspace_id is not null then
    return workspace_id;
  end if;

  select lower(email) into user_email
  from auth.users
  where id = auth.uid();

  select organization_id, role into workspace_id, invited_role
  from public.employees
  where lower(email) = user_email
    and login_status <> 'disabled'
  order by created_at desc
  limit 1;

  if workspace_id is not null then
    insert into public.organization_members (organization_id, user_id, role)
    values (
      workspace_id,
      auth.uid(),
      case invited_role
        when 'superadmin' then 'owner'
        when 'admin' then 'admin'
        when 'manager' then 'manager'
        else 'member'
      end
    )
    on conflict (organization_id, user_id) do update
      set role = excluded.role;

    update public.employees
    set login_status = 'active'
    where organization_id = workspace_id
      and lower(email) = user_email;

    return workspace_id;
  end if;

  select coalesce(raw_user_meta_data ->> 'company_name', 'My manufacturing workspace')
  into workspace_name
  from auth.users
  where id = auth.uid();

  insert into public.organizations (name, created_by)
  values (workspace_name, auth.uid())
  returning id into workspace_id;

  insert into public.organization_members (organization_id, user_id, role)
  values (workspace_id, auth.uid(), 'owner');

  insert into public.organization_subscriptions (organization_id, status, trial_ends_at)
  values (workspace_id, 'trial', now() + interval '30 days')
  on conflict (organization_id) do nothing;

  return workspace_id;
end;
$$;

drop function if exists public.get_current_workspace_access();
create function public.get_current_workspace_access()
returns table (
  organization_id uuid,
  organization_name text,
  role text,
  department text,
  subscription_status text,
  access_ends_at timestamptz,
  support_email text,
  support_phone text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  access_row record;
begin
  select
    m.organization_id,
    o.name as organization_name,
    case
      when m.role = 'owner' then 'superadmin'
      when e.role is not null then e.role
      when m.role = 'member' then 'employee'
      else m.role
    end as member_role,
    e.department as member_department,
    s.status,
    coalesce(s.access_ends_at, s.trial_ends_at) as ends_at,
    s.support_email,
    s.support_phone
  into access_row
  from public.organization_members m
  join public.organizations o on o.id = m.organization_id
  join public.organization_subscriptions s on s.organization_id = m.organization_id
  join auth.users u on u.id = m.user_id
  left join public.employees e
    on e.organization_id = m.organization_id
   and lower(e.email) = lower(u.email)
   and e.login_status <> 'disabled'
  where m.user_id = auth.uid()
  limit 1;

  if access_row.organization_id is null then
    return;
  end if;

  insert into public.organization_access_events (organization_id, user_id, event_type, subscription_status)
  values (
    access_row.organization_id,
    auth.uid(),
    case when public.has_active_organization_access(access_row.organization_id) then 'desktop_open' else 'access_blocked' end,
    access_row.status
  );

  return query
  select
    access_row.organization_id,
    access_row.organization_name,
    access_row.member_role,
    access_row.member_department,
    access_row.status,
    access_row.ends_at,
    access_row.support_email,
    access_row.support_phone;
end;
$$;

-- 2. Purchase Requests & Purchase Orders (3-step workflow, no PO number, Sheets support) ---

alter table public.bom_purchase_requests
  alter column job_id drop not null;

alter table public.bom_purchase_requests
  add column if not exists requested_by uuid references auth.users(id) on delete set null;

alter table public.bom_purchase_requests
  add column if not exists notes text;

alter table public.bom_purchase_requests
  drop constraint if exists bom_purchase_requests_status_check;

alter table public.bom_purchase_requests
  add constraint bom_purchase_requests_status_check
  check (status in ('pending', 'ordered', 'purchased', 'cancelled'));

create or replace function public.create_purchase_request(
  material text,
  material_quantity numeric,
  material_unit text,
  request_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace uuid;
  member_role text;
  emp public.employees;
  request_id uuid;
begin
  select organization_id, role into workspace, member_role
  from public.organization_members
  where user_id = auth.uid()
  limit 1;

  if workspace is null then
    raise exception 'Workspace not found';
  end if;

  emp := public.current_employee_record(workspace);
  if member_role <> 'owner' and not (
    emp.id is not null and emp.department = 'Manufacturing' and emp.role in ('manager', 'admin')
  ) then
    raise exception 'Only Manufacturing Manager, Manufacturing Admin, or Super Admin can create purchase requests';
  end if;

  if nullif(trim(material), '') is null or material_quantity is null or material_quantity <= 0 or nullif(trim(material_unit), '') is null then
    raise exception 'Enter a material name, valid quantity, and unit';
  end if;

  insert into public.bom_purchase_requests (
    organization_id, job_id, material_name, planned_quantity, unit, status, requested_by, notes
  ) values (
    workspace, null, trim(material), material_quantity, trim(material_unit), 'pending', auth.uid(), nullif(trim(coalesce(request_notes, '')), '')
  )
  returning id into request_id;

  return request_id;
end;
$$;

create or replace function public.create_purchase_order(
  supplier text,
  po_number text,
  material text,
  material_code text,
  material_quantity numeric,
  material_unit text,
  material_unit_cost numeric
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace uuid;
  member_role text;
  emp public.employees;
  created_order uuid;
begin
  select organization_id, role into workspace, member_role
  from public.organization_members
  where user_id = auth.uid()
  limit 1;

  if workspace is null then
    raise exception 'Workspace not found';
  end if;

  emp := public.current_employee_record(workspace);
  if member_role <> 'owner' and not (
    emp.id is not null and emp.department = 'Marketing' and emp.role in ('manager', 'admin')
  ) then
    raise exception 'Only Marketing Manager, Marketing Admin, or Super Admin can approve and create Purchase Orders';
  end if;

  if nullif(trim(supplier), '') is null then
    raise exception 'Enter the vendor name';
  end if;
  if material_quantity is null or material_quantity <= 0 or material_unit_cost is null or material_unit_cost < 0 then
    raise exception 'Enter a valid quantity and unit cost';
  end if;

  insert into public.purchase_orders (
    organization_id, supplier_name, purchase_order_number, material_name, material_sku,
    quantity, unit, unit_cost, total_amount, status, received_at
  ) values (
    workspace, trim(supplier), nullif(trim(coalesce(po_number, '')), ''), trim(material), nullif(trim(coalesce(material_code, '')), ''),
    material_quantity, trim(material_unit), material_unit_cost, material_quantity * material_unit_cost,
    'ordered', null
  )
  returning id into created_order;

  return created_order;
end;
$$;

create or replace function public.accept_purchase_request_create_po(
  request_id uuid,
  supplier text,
  material_quantity numeric,
  material_unit text,
  material_unit_cost numeric
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace uuid;
  member_role text;
  emp public.employees;
  req public.bom_purchase_requests;
  created_order uuid;
begin
  select organization_id, role into workspace, member_role
  from public.organization_members
  where user_id = auth.uid()
  limit 1;

  if workspace is null then
    raise exception 'Workspace not found';
  end if;

  emp := public.current_employee_record(workspace);
  if member_role <> 'owner' and not (
    emp.id is not null and emp.department = 'Marketing' and emp.role in ('manager', 'admin')
  ) then
    raise exception 'Only Marketing Manager, Marketing Admin, or Super Admin can accept purchase requests and create Purchase Orders';
  end if;

  select * into req
  from public.bom_purchase_requests
  where id = request_id and organization_id = workspace
  for update;

  if req.id is null then
    raise exception 'Purchase request not found';
  end if;
  if req.status <> 'pending' then
    raise exception 'This purchase request has already been processed';
  end if;
  if nullif(trim(supplier), '') is null then
    raise exception 'Enter the vendor name';
  end if;
  if material_quantity is null or material_quantity <= 0 or material_unit_cost is null or material_unit_cost < 0 then
    raise exception 'Enter a valid quantity and unit cost';
  end if;

  insert into public.purchase_orders (
    organization_id, supplier_name, purchase_order_number, material_name, material_sku,
    quantity, unit, unit_cost, total_amount, status, received_at
  ) values (
    workspace, trim(supplier), null, req.material_name, null,
    material_quantity, coalesce(nullif(trim(material_unit), ''), req.unit), material_unit_cost,
    material_quantity * material_unit_cost, 'ordered', null
  )
  returning id into created_order;

  update public.bom_purchase_requests
  set status = 'ordered',
      purchase_order_id = created_order,
      planned_quantity = material_quantity,
      unit = coalesce(nullif(trim(material_unit), ''), req.unit)
  where id = req.id;

  return created_order;
end;
$$;

create or replace function public.update_purchase_order(
  order_id uuid,
  supplier text,
  po_number text,
  material text,
  material_code text,
  material_quantity numeric,
  material_unit text,
  material_unit_cost numeric,
  revision_note text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace uuid;
  member_role text;
  emp public.employees;
  existing_po public.purchase_orders;
begin
  select organization_id, role into workspace, member_role
  from public.organization_members
  where user_id = auth.uid()
  limit 1;
  if workspace is null then raise exception 'Workspace not found'; end if;

  emp := public.current_employee_record(workspace);
  if member_role <> 'owner' and not (
    emp.id is not null and emp.department = 'Marketing' and emp.role in ('manager', 'admin')
  ) then
    raise exception 'Only Marketing Manager, Marketing Admin, or Super Admin can update Purchase Orders';
  end if;

  select * into existing_po from public.purchase_orders where id = order_id and organization_id = workspace for update;
  if existing_po.id is null then raise exception 'Purchase order not found'; end if;
  if existing_po.status = 'received' then raise exception 'A delivered PO cannot be edited because its material is already in inventory'; end if;
  if material_quantity is null or material_quantity <= 0 or material_unit_cost is null or material_unit_cost < 0 then
    raise exception 'Enter a valid quantity and unit cost';
  end if;

  update public.purchase_orders
  set supplier_name = trim(supplier),
      purchase_order_number = nullif(trim(coalesce(po_number, '')), ''),
      material_name = trim(material),
      material_sku = nullif(trim(coalesce(material_code, '')), ''),
      quantity = material_quantity,
      unit = trim(material_unit),
      unit_cost = material_unit_cost,
      total_amount = material_quantity * material_unit_cost
  where id = order_id;
end;
$$;

create or replace function public.receive_purchase_order(order_id uuid, delivered_on date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  po public.purchase_orders;
  workspace uuid;
  member_role text;
  emp public.employees;
  existing_material public.raw_materials;
  material_key text;
begin
  select organization_id, role into workspace, member_role
  from public.organization_members
  where user_id = auth.uid()
  limit 1;

  if workspace is null then
    raise exception 'Workspace not found';
  end if;

  emp := public.current_employee_record(workspace);
  if member_role <> 'owner' and not (
    emp.id is not null and emp.department = 'Manufacturing' and emp.role in ('manager', 'admin')
  ) then
    raise exception 'Only Manufacturing Manager, Manufacturing Admin, or Super Admin can mark delivery and receive into inventory';
  end if;

  if delivered_on is null then
    raise exception 'Choose the received date';
  end if;

  select * into po
  from public.purchase_orders
  where id = order_id and organization_id = workspace
  for update;

  if po.id is null then
    raise exception 'Purchase order not found';
  end if;
  if po.status = 'received' then
    raise exception 'Purchase order already received';
  end if;

  -- Match existing material case-insensitively so re-purchases always update stock.
  select * into existing_material
  from public.raw_materials
  where organization_id = workspace
    and (
      lower(trim(name)) = lower(trim(po.material_name))
      or (nullif(po.material_sku, '') is not null and lower(trim(coalesce(sku, ''))) = lower(trim(po.material_sku)))
    )
  order by created_at asc
  limit 1
  for update;

  if existing_material.id is not null then
    update public.raw_materials
    set stock = stock + po.quantity,
        cost = po.unit_cost,
        unit = coalesce(nullif(trim(po.unit), ''), unit),
        last_delivered_at = delivered_on
    where id = existing_material.id;
  else
    material_key := coalesce(nullif(trim(coalesce(po.material_sku, '')), ''), trim(po.material_name));
    insert into public.raw_materials (organization_id, name, sku, stock, unit, cost, last_delivered_at)
    values (workspace, trim(po.material_name), material_key, po.quantity, po.unit, po.unit_cost, delivered_on)
    on conflict (organization_id, sku) do update
      set stock = public.raw_materials.stock + excluded.stock,
          cost = excluded.cost,
          unit = excluded.unit,
          name = excluded.name,
          last_delivered_at = excluded.last_delivered_at;
  end if;

  update public.purchase_orders
  set status = 'received',
      received_at = delivered_on::timestamptz
  where id = po.id;

  update public.bom_purchase_requests
  set status = 'purchased',
      purchased_at = now()
  where purchase_order_id = po.id;
end;
$$;

create or replace function public.delete_purchase_order(order_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace uuid;
  existing_po public.purchase_orders;
  existing_material public.raw_materials;
begin
  select organization_id into workspace
  from public.organization_members
  where user_id = auth.uid()
  limit 1;

  select * into existing_po
  from public.purchase_orders
  where id = order_id and organization_id = workspace
  for update;

  if existing_po.id is null then
    raise exception 'Purchase order not found';
  end if;

  if existing_po.status = 'received' then
    select * into existing_material
    from public.raw_materials
    where organization_id = workspace
      and (
        lower(trim(name)) = lower(trim(existing_po.material_name))
        or (nullif(existing_po.material_sku, '') is not null and lower(trim(coalesce(sku, ''))) = lower(trim(existing_po.material_sku)))
      )
    order by created_at asc
    limit 1
    for update;

    if existing_material.id is null or existing_material.stock < existing_po.quantity then
      raise exception 'This delivered PO cannot be deleted because some material has already been issued';
    end if;
    update public.raw_materials
    set stock = stock - existing_po.quantity
    where id = existing_material.id;
  end if;

  update public.bom_purchase_requests
  set status = 'cancelled', purchase_order_id = null
  where purchase_order_id = existing_po.id and status <> 'purchased';

  delete from public.purchase_orders where id = existing_po.id;
end;
$$;

-- 3. Job Card: immediate sheet deduction, completion -> BOM deduction + Qty 1 Finished Good ---

create or replace function public.create_job_card(
  p_job_name text,
  p_customer_name text default null,
  p_design_requirements text default null,
  p_design_image_url text default null,
  p_design_image_urls jsonb default '[]'::jsonb,
  p_height numeric default 0,
  p_breadth numeric default 0,
  p_length numeric default 0,
  p_sheet_count numeric default 0
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace uuid;
  member_role text;
  emp public.employees;
  sheets_row public.raw_materials;
  created_job_id uuid;
begin
  select organization_id, role into workspace, member_role
  from public.organization_members
  where user_id = auth.uid()
  limit 1;
  if workspace is null then raise exception 'Workspace not found'; end if;

  emp := public.current_employee_record(workspace);
  if member_role <> 'owner' and not (
    emp.id is not null and emp.department = 'Manufacturing' and emp.role in ('manager', 'admin')
  ) then
    raise exception 'Only Manufacturing Admin, Manufacturing Manager, or Super Admin can manage Job Cards';
  end if;

  if nullif(trim(p_job_name), '') is null then
    raise exception 'Enter a job name';
  end if;

  if coalesce(p_sheet_count, 0) > 0 then
    select * into sheets_row
    from public.raw_materials
    where organization_id = workspace
      and lower(trim(name)) = 'sheets'
    order by created_at asc
    limit 1
    for update;

    if sheets_row.id is null or sheets_row.stock < p_sheet_count then
      raise exception 'Not enough Sheets in inventory (available: %). Create and receive a Sheets Purchase Order first.', coalesce(sheets_row.stock, 0);
    end if;

    update public.raw_materials
    set stock = stock - p_sheet_count
    where id = sheets_row.id;
  end if;

  insert into public.jobs (
    organization_id, job_name, project_name, customer_name, design_requirements,
    design_image_url, design_image_urls, height, breadth, length, sheet_count, status
  ) values (
    workspace, trim(p_job_name), null, nullif(trim(coalesce(p_customer_name, '')), ''),
    nullif(trim(coalesce(p_design_requirements, '')), ''),
    p_design_image_url, coalesce(p_design_image_urls, '[]'::jsonb),
    coalesce(p_height, 0), coalesce(p_breadth, 0), coalesce(p_length, 0), coalesce(p_sheet_count, 0), 'planned'
  )
  returning id into created_job_id;

  return created_job_id;
end;
$$;

create or replace function public.update_job_card(
  p_job_id uuid,
  p_job_name text,
  p_customer_name text default null,
  p_design_requirements text default null,
  p_design_image_url text default null,
  p_design_image_urls jsonb default '[]'::jsonb,
  p_height numeric default 0,
  p_breadth numeric default 0,
  p_length numeric default 0,
  p_sheet_count numeric default 0
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace uuid;
  member_role text;
  emp public.employees;
  existing_job public.jobs;
  sheets_row public.raw_materials;
  sheet_diff numeric;
begin
  select organization_id, role into workspace, member_role
  from public.organization_members
  where user_id = auth.uid()
  limit 1;
  if workspace is null then raise exception 'Workspace not found'; end if;

  emp := public.current_employee_record(workspace);
  if member_role <> 'owner' and not (
    emp.id is not null and emp.department = 'Manufacturing' and emp.role in ('manager', 'admin')
  ) then
    raise exception 'Only Manufacturing Admin, Manufacturing Manager, or Super Admin can manage Job Cards';
  end if;

  select * into existing_job
  from public.jobs
  where id = p_job_id and organization_id = workspace
  for update;

  if existing_job.id is null then raise exception 'Job card not found'; end if;

  sheet_diff := coalesce(p_sheet_count, 0) - coalesce(existing_job.sheet_count, 0);
  if sheet_diff <> 0 and existing_job.status <> 'completed' then
    select * into sheets_row
    from public.raw_materials
    where organization_id = workspace
      and lower(trim(name)) = 'sheets'
    order by created_at asc
    limit 1
    for update;

    if sheet_diff > 0 then
      if sheets_row.id is null or sheets_row.stock < sheet_diff then
        raise exception 'Not enough Sheets in inventory for the updated sheet count (available: %)', coalesce(sheets_row.stock, 0);
      end if;
      update public.raw_materials set stock = stock - sheet_diff where id = sheets_row.id;
    elsif sheets_row.id is not null then
      update public.raw_materials set stock = stock + (-sheet_diff) where id = sheets_row.id;
    end if;
  end if;

  update public.jobs
  set job_name = trim(p_job_name),
      customer_name = nullif(trim(coalesce(p_customer_name, '')), ''),
      design_requirements = nullif(trim(coalesce(p_design_requirements, '')), ''),
      design_image_url = p_design_image_url,
      design_image_urls = coalesce(p_design_image_urls, '[]'::jsonb),
      height = coalesce(p_height, 0),
      breadth = coalesce(p_breadth, 0),
      length = coalesce(p_length, 0),
      sheet_count = coalesce(p_sheet_count, 0)
  where id = existing_job.id;
end;
$$;

create or replace function public.delete_job_card(p_job_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace uuid;
  member_role text;
  emp public.employees;
  existing_job public.jobs;
  sheets_row public.raw_materials;
begin
  select organization_id, role into workspace, member_role
  from public.organization_members
  where user_id = auth.uid()
  limit 1;
  if workspace is null then raise exception 'Workspace not found'; end if;

  emp := public.current_employee_record(workspace);
  if member_role <> 'owner' and not (
    emp.id is not null and emp.department = 'Manufacturing' and emp.role in ('manager', 'admin')
  ) then
    raise exception 'Only Manufacturing Admin, Manufacturing Manager, or Super Admin can delete Job Cards';
  end if;

  select * into existing_job
  from public.jobs
  where id = p_job_id and organization_id = workspace
  for update;

  if existing_job.id is null then raise exception 'Job card not found'; end if;

  if existing_job.status <> 'completed' and coalesce(existing_job.sheet_count, 0) > 0 then
    select * into sheets_row
    from public.raw_materials
    where organization_id = workspace
      and lower(trim(name)) = 'sheets'
    order by created_at asc
    limit 1
    for update;

    if sheets_row.id is not null then
      update public.raw_materials
      set stock = stock + existing_job.sheet_count
      where id = sheets_row.id;
    end if;
  end if;

  delete from public.jobs where id = existing_job.id;
end;
$$;

create or replace function public.complete_job_card(p_job_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace uuid;
  member_role text;
  emp public.employees;
  target_job public.jobs;
  bom_row record;
  mat_row public.raw_materials;
  existing_product public.products;
begin
  select organization_id, role into workspace, member_role
  from public.organization_members
  where user_id = auth.uid()
  limit 1;
  if workspace is null then raise exception 'Workspace not found'; end if;

  emp := public.current_employee_record(workspace);
  if member_role <> 'owner' and not (
    emp.id is not null and emp.department = 'Manufacturing' and emp.role in ('manager', 'admin')
  ) then
    raise exception 'Only Manufacturing Admin, Manufacturing Manager, or Super Admin can complete Job Cards';
  end if;

  select * into target_job
  from public.jobs
  where id = p_job_id and organization_id = workspace
  for update;

  if target_job.id is null then raise exception 'Job card not found'; end if;
  if target_job.status = 'completed' then raise exception 'This job card is already completed'; end if;

  for bom_row in
    select * from public.job_bom_items
    where job_id = target_job.id and organization_id = workspace
  loop
    select * into mat_row
    from public.raw_materials
    where organization_id = workspace
      and (
        (bom_row.raw_material_id is not null and id = bom_row.raw_material_id)
        or lower(trim(name)) = lower(trim(bom_row.material_name))
      )
    order by created_at asc
    limit 1
    for update;

    if mat_row.id is null or mat_row.stock < bom_row.planned_quantity then
      raise exception 'Insufficient raw material "%" in inventory (need %, available %). Receive its Purchase Order first.',
        bom_row.material_name, bom_row.planned_quantity, coalesce(mat_row.stock, 0);
    end if;

    update public.raw_materials
    set stock = stock - bom_row.planned_quantity
    where id = mat_row.id;
  end loop;

  update public.jobs
  set status = 'completed'
  where id = target_job.id;

  -- Add quantity 1 finished product in the name of the job card.
  select * into existing_product
  from public.products
  where organization_id = workspace
    and lower(trim(name)) = lower(trim(target_job.job_name))
  order by created_at asc
  limit 1
  for update;

  if existing_product.id is not null then
    update public.products
    set stock = stock + 1
    where id = existing_product.id;
  else
    insert into public.products (organization_id, name, sku, stock, price)
    values (workspace, trim(target_job.job_name), null, 1, 0);
  end if;
end;
$$;

-- 4. Process Builder (Super Admin assigns Manufacturing Manager/Admin per product) -------

alter table public.products
  add column if not exists assigned_manager_id uuid references public.employees(id) on delete set null;

drop function if exists public.replace_product_process_plan(uuid, text[], text);
drop function if exists public.complete_my_assigned_process(uuid);
drop function if exists public.record_dispatch(uuid, text, text, numeric);

create or replace function public.replace_product_process_plan(
  target_product_id uuid,
  process_names text[],
  fetch_mode text,
  target_manager_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace_id uuid;
  member_role text;
  process_name text;
  position integer := 0;
begin
  select organization_id, role into workspace_id, member_role
  from public.organization_members
  where user_id = auth.uid()
  limit 1;

  if workspace_id is null then raise exception 'Workspace access not found'; end if;
  if member_role <> 'owner' then raise exception 'Only Super Admin can configure Process Builder'; end if;
  if fetch_mode not in ('automatic', 'manual') then raise exception 'Choose automatic or manual material fetch'; end if;
  if not exists (select 1 from public.products where id = target_product_id and organization_id = workspace_id) then
    raise exception 'Finished product not found';
  end if;
  if coalesce(array_length(process_names, 1), 0) = 0 then raise exception 'Add at least one process'; end if;

  if target_manager_id is not null then
    if not exists (
      select 1 from public.employees
      where id = target_manager_id
        and organization_id = workspace_id
        and department = 'Manufacturing'
        and role in ('manager', 'admin')
        and login_status <> 'disabled'
    ) then
      raise exception 'Assigned owner must be a Manufacturing Manager or Admin';
    end if;
  end if;

  update public.products
  set assigned_manager_id = target_manager_id
  where id = target_product_id and organization_id = workspace_id;

  delete from public.process_definitions
  where product_id = target_product_id and organization_id = workspace_id;

  foreach process_name in array process_names loop
    position := position + 1;
    if nullif(trim(process_name), '') is null then raise exception 'Every process needs a name'; end if;
    insert into public.process_definitions (organization_id, product_id, name, material_fetch_mode)
    values (workspace_id, target_product_id, position::text || '. ' || trim(process_name), fetch_mode);
  end loop;
end;
$$;

-- 5. Process Work Assignments & WIP & Material Procurement -------------------------------

alter table public.process_work_assignments
  drop constraint if exists process_work_assignments_status_check;

alter table public.process_work_assignments
  add constraint process_work_assignments_status_check
  check (status in ('pending', 'in_progress', 'completed'));

alter table public.process_work_assignments
  add column if not exists started_at timestamptz;

alter table public.process_work_assignments
  add column if not exists completed_quantity numeric;

alter table public.process_work_assignments
  add column if not exists output_name text;

alter table public.work_in_progress
  add column if not exists item_name text;

alter table public.work_in_progress
  drop constraint if exists work_in_progress_quantity_check;

alter table public.work_in_progress
  add constraint work_in_progress_quantity_check
  check (quantity >= 0);

alter table public.material_requests
  alter column raw_material_id drop not null;

alter table public.material_requests
  add column if not exists wip_id uuid references public.work_in_progress(id) on delete set null;

alter table public.material_requests
  add column if not exists item_type text not null default 'raw_material' check (item_type in ('raw_material', 'wip'));

alter table public.material_requests
  add column if not exists item_name text;

alter table public.material_requests
  add column if not exists process_assignment_id uuid references public.process_work_assignments(id) on delete set null;

create or replace function public.assign_process_employee(
  target_process_id uuid,
  target_employee_id uuid default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace uuid;
  member_role text;
  caller_emp public.employees;
  target_process public.process_definitions;
  target_product public.products;
begin
  select organization_id, role into workspace, member_role
  from public.organization_members
  where user_id = auth.uid()
  limit 1;
  if workspace is null then raise exception 'Workspace not found'; end if;

  caller_emp := public.current_employee_record(workspace);

  select * into target_process
  from public.process_definitions
  where id = target_process_id and organization_id = workspace;
  if target_process.id is null then raise exception 'Process not found'; end if;

  select * into target_product
  from public.products
  where id = target_process.product_id and organization_id = workspace;

  if member_role <> 'owner' then
    if caller_emp.id is null or caller_emp.department <> 'Manufacturing' or caller_emp.role not in ('manager', 'admin') then
      raise exception 'Only the assigned Manufacturing Manager or Admin can assign processes';
    end if;
    if target_product.assigned_manager_id is distinct from caller_emp.id then
      raise exception 'You can only assign processes for products assigned to you in Process Builder';
    end if;
  end if;

  if target_employee_id is null then
    delete from public.process_work_assignments
    where organization_id = workspace and process_id = target_process_id;
    update public.employees
    set assigned_process_id = null
    where organization_id = workspace and assigned_process_id = target_process_id;
    return;
  end if;

  if not exists (
    select 1 from public.employees
    where id = target_employee_id
      and organization_id = workspace
      and department = 'Manufacturing'
      and role = 'employee'
      and login_status = 'active'
  ) then
    raise exception 'Selected person must be an active Manufacturing employee';
  end if;

  update public.employees
  set assigned_process_id = null
  where organization_id = workspace and assigned_process_id = target_process_id;

  update public.employees
  set assigned_process_id = target_process_id
  where id = target_employee_id and organization_id = workspace;

  insert into public.process_work_assignments (
    organization_id, product_id, process_id, employee_id, status, assigned_at, started_at, completed_at, completed_quantity, output_name
  ) values (
    workspace, target_process.product_id, target_process_id, target_employee_id, 'pending', now(), null, null, null, null
  )
  on conflict (organization_id, process_id)
  do update set employee_id = excluded.employee_id,
                product_id = excluded.product_id,
                status = 'pending',
                assigned_at = now(),
                started_at = null,
                completed_at = null,
                completed_quantity = null,
                output_name = null;
end;
$$;

create or replace function public.start_my_assigned_process(work_assignment_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace uuid;
  current_employee_id uuid;
  assignment public.process_work_assignments;
  target_process public.process_definitions;
begin
  select organization_id into workspace
  from public.organization_members
  where user_id = auth.uid()
  limit 1;
  if workspace is null then raise exception 'Workspace not found'; end if;

  select id into current_employee_id
  from public.employees
  where organization_id = workspace
    and lower(email) = (select lower(email) from auth.users where id = auth.uid())
    and login_status = 'active'
  limit 1;
  if current_employee_id is null then raise exception 'No active employee profile is linked to this login'; end if;

  select * into assignment
  from public.process_work_assignments
  where id = work_assignment_id
    and organization_id = workspace
    and employee_id = current_employee_id
    and status = 'pending'
  for update;
  if assignment.id is null then raise exception 'This pending work assignment is not available to your account'; end if;

  select * into target_process
  from public.process_definitions
  where id = assignment.process_id and organization_id = workspace;

  if exists (
    select 1
    from public.process_definitions earlier_process
    left join public.process_work_assignments earlier_work
      on earlier_work.process_id = earlier_process.id
     and earlier_work.organization_id = workspace
    where earlier_process.organization_id = workspace
      and earlier_process.product_id = assignment.product_id
      and earlier_process.created_at < target_process.created_at
      and coalesce(earlier_work.status, 'pending') <> 'completed'
  ) then
    raise exception 'Complete the earlier process before starting this process';
  end if;

  update public.process_work_assignments
  set status = 'in_progress', started_at = now()
  where id = assignment.id;
end;
$$;

create or replace function public.complete_my_assigned_process(
  work_assignment_id uuid,
  output_quantity numeric default 1,
  custom_name text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace uuid;
  current_employee_id uuid;
  assignment public.process_work_assignments;
  target_process public.process_definitions;
  base_product public.products;
  target_product public.products;
  later_process_exists boolean;
  final_name text;
begin
  if output_quantity is null or output_quantity <= 0 then
    raise exception 'Enter a valid quantity greater than zero';
  end if;

  select organization_id into workspace
  from public.organization_members
  where user_id = auth.uid()
  limit 1;
  if workspace is null then raise exception 'Workspace not found'; end if;

  select id into current_employee_id
  from public.employees
  where organization_id = workspace
    and lower(email) = (select lower(email) from auth.users where id = auth.uid())
    and login_status = 'active'
  limit 1;
  if current_employee_id is null then raise exception 'No active employee profile is linked to this login'; end if;

  select * into assignment
  from public.process_work_assignments
  where id = work_assignment_id
    and organization_id = workspace
    and employee_id = current_employee_id
    and status in ('pending', 'in_progress')
  for update;
  if assignment.id is null then raise exception 'This work assignment is not available to your account'; end if;

  select * into target_process
  from public.process_definitions
  where id = assignment.process_id and organization_id = workspace;

  select * into base_product
  from public.products
  where id = assignment.product_id and organization_id = workspace;

  if exists (
    select 1
    from public.process_definitions earlier_process
    left join public.process_work_assignments earlier_work
      on earlier_work.process_id = earlier_process.id
     and earlier_work.organization_id = workspace
    where earlier_process.organization_id = workspace
      and earlier_process.product_id = assignment.product_id
      and earlier_process.created_at < target_process.created_at
      and coalesce(earlier_work.status, 'pending') <> 'completed'
  ) then
    raise exception 'Complete the earlier process before marking this process done';
  end if;

  final_name := coalesce(nullif(trim(coalesce(custom_name, '')), ''), base_product.name);

  update public.process_work_assignments
  set status = 'completed',
      started_at = coalesce(started_at, now()),
      completed_at = now(),
      completed_quantity = output_quantity,
      output_name = nullif(trim(coalesce(custom_name, '')), '')
  where id = assignment.id;

  select exists (
    select 1 from public.process_definitions later_process
    where later_process.organization_id = workspace
      and later_process.product_id = assignment.product_id
      and later_process.created_at > target_process.created_at
  ) into later_process_exists;

  if later_process_exists then
    insert into public.work_in_progress (
      organization_id, product_id, process_id, employee_id, work_assignment_id, quantity, item_name
    ) values (
      workspace, assignment.product_id, assignment.process_id, current_employee_id, assignment.id, output_quantity, final_name
    )
    on conflict (work_assignment_id) do update
      set quantity = excluded.quantity,
          item_name = excluded.item_name,
          completed_at = now();
  else
    select * into target_product
    from public.products
    where organization_id = workspace
      and lower(trim(name)) = lower(trim(final_name))
    order by created_at asc
    limit 1
    for update;

    if target_product.id is not null then
      update public.products
      set stock = stock + output_quantity
      where id = target_product.id;
    else
      insert into public.products (organization_id, name, sku, stock, price)
      values (workspace, final_name, null, output_quantity, 0);
    end if;
  end if;
end;
$$;

create or replace function public.procure_material_or_wip(
  target_type text,
  target_id uuid,
  req_quantity numeric,
  assignment_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace uuid;
  raw_row public.raw_materials;
  wip_row public.work_in_progress;
  wip_product_name text;
  request_id uuid;
begin
  select organization_id into workspace
  from public.organization_members
  where user_id = auth.uid()
  limit 1;
  if workspace is null then raise exception 'Workspace not found'; end if;

  if req_quantity is null or req_quantity <= 0 then
    raise exception 'Requested quantity must be greater than zero';
  end if;

  if target_type = 'raw_material' then
    select * into raw_row
    from public.raw_materials
    where id = target_id and organization_id = workspace
    for update;

    if raw_row.id is null then raise exception 'Raw material not found'; end if;
    if raw_row.stock < req_quantity then
      raise exception 'Requested quantity exceeds available raw material stock (%)', raw_row.stock;
    end if;

    insert into public.material_requests (
      organization_id, raw_material_id, wip_id, item_type, item_name,
      quantity, purpose, status, requested_by, process_assignment_id
    ) values (
      workspace, raw_row.id, null, 'raw_material', raw_row.name,
      req_quantity, null, 'requested', auth.uid(), assignment_id
    )
    returning id into request_id;

    return request_id;

  elsif target_type = 'wip' then
    select * into wip_row
    from public.work_in_progress
    where id = target_id and organization_id = workspace
    for update;

    if wip_row.id is null then raise exception 'Work in progress item not found'; end if;
    if wip_row.quantity < req_quantity then
      raise exception 'Requested quantity exceeds available work in progress stock (%)', wip_row.quantity;
    end if;

    select name into wip_product_name
    from public.products
    where id = wip_row.product_id;

    update public.work_in_progress
    set quantity = quantity - req_quantity
    where id = wip_row.id;

    -- WIP procurement requires no manager approval; release immediately.
    insert into public.material_requests (
      organization_id, raw_material_id, wip_id, item_type, item_name,
      quantity, purpose, status, requested_by, approved_by, released_at, process_assignment_id
    ) values (
      workspace, null, wip_row.id, 'wip', coalesce(nullif(wip_row.item_name, ''), wip_product_name, 'WIP Item'),
      req_quantity, 'Procured from Work in Progress', 'released', auth.uid(), auth.uid(), now(), assignment_id
    )
    returning id into request_id;

    return request_id;
  else
    raise exception 'Invalid procurement item type';
  end if;
end;
$$;

create or replace function public.approve_material_request(request_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace uuid;
  member_role text;
  emp public.employees;
begin
  select organization_id, role into workspace, member_role
  from public.organization_members
  where user_id = auth.uid()
  limit 1;
  if workspace is null then raise exception 'Workspace not found'; end if;

  emp := public.current_employee_record(workspace);
  if member_role <> 'owner' and not (
    emp.id is not null and emp.department = 'Manufacturing' and emp.role in ('manager', 'admin')
  ) then
    raise exception 'Only Manufacturing Manager, Manufacturing Admin, or Super Admin can approve raw material requests';
  end if;

  update public.material_requests
  set status = 'approved', approved_by = auth.uid()
  where id = request_id
    and organization_id = workspace
    and status = 'requested';

  if not found then
    raise exception 'Pending material request not found';
  end if;
end;
$$;

-- 6. Dispatch Cost ------------------------------------------------------------------------

alter table public.dispatches
  add column if not exists cost numeric not null default 0 check (cost >= 0);

create or replace function public.record_dispatch(
  product_uuid uuid,
  customer text,
  dispatch_ref text,
  dispatch_quantity numeric,
  dispatch_cost numeric default 0
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  current_stock numeric;
  workspace uuid;
  member_role text;
  emp public.employees;
begin
  select organization_id, role into workspace, member_role
  from public.organization_members
  where user_id = auth.uid()
  limit 1;
  if workspace is null then raise exception 'Workspace not found'; end if;

  emp := public.current_employee_record(workspace);
  if member_role <> 'owner' and not (
    emp.id is not null and emp.department = 'Manufacturing' and emp.role in ('manager', 'admin')
  ) then
    raise exception 'Only Manufacturing Manager, Manufacturing Admin, or Super Admin can record dispatches';
  end if;

  select stock into current_stock
  from public.products
  where id = product_uuid and organization_id = workspace
  for update;

  if current_stock is null then raise exception 'Finished product not found'; end if;
  if dispatch_quantity is null or dispatch_quantity <= 0 or dispatch_quantity > current_stock then
    raise exception 'Dispatch quantity exceeds available finished goods inventory';
  end if;
  if coalesce(dispatch_cost, 0) < 0 then
    raise exception 'Dispatch cost cannot be negative';
  end if;

  insert into public.dispatches (organization_id, product_id, customer_name, dispatch_number, quantity, cost)
  values (workspace, product_uuid, trim(customer), nullif(trim(coalesce(dispatch_ref, '')), ''), dispatch_quantity, coalesce(dispatch_cost, 0));

  update public.products
  set stock = stock - dispatch_quantity
  where id = product_uuid;
end;
$$;

-- 7. Attendance (Crumb-style: HR Manager/Admin selects employee, date, full_day/half_day/leave) --

alter table public.attendance
  drop constraint if exists attendance_status_check;

alter table public.attendance
  add constraint attendance_status_check
  check (status in ('full_day', 'half_day', 'leave', 'present', 'absent'));

create or replace function public.mark_employee_attendance(
  target_employee_id uuid,
  target_date date,
  attendance_status text
)
returns public.attendance
language plpgsql
security definer
set search_path = public
as $$
declare
  workspace_id uuid;
  member_role text;
  caller_emp public.employees;
  target_emp public.employees;
  saved_attendance public.attendance;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if attendance_status not in ('full_day', 'half_day', 'leave') then
    raise exception 'Select Full day, Half day, or Leave';
  end if;
  if target_date is null then raise exception 'Select an attendance date'; end if;

  select organization_id, role into workspace_id, member_role
  from public.organization_members
  where user_id = auth.uid()
  limit 1;
  if workspace_id is null then raise exception 'Workspace not found'; end if;

  caller_emp := public.current_employee_record(workspace_id);
  if member_role <> 'owner' and not (
    caller_emp.id is not null and caller_emp.department = 'HR' and caller_emp.role in ('manager', 'admin')
  ) then
    raise exception 'Only HR Manager, HR Admin, or Super Admin can mark attendance';
  end if;

  select * into target_emp
  from public.employees
  where id = target_employee_id and organization_id = workspace_id;

  if target_emp.id is null then raise exception 'Employee not found'; end if;

  insert into public.attendance (organization_id, employee_name, attendance_date, status)
  values (workspace_id, target_emp.full_name, target_date, attendance_status)
  on conflict (organization_id, employee_name, attendance_date)
  do update set status = excluded.status
  returning * into saved_attendance;

  return saved_attendance;
end;
$$;

grant execute on function
  public.current_employee_record(uuid),
  public.ensure_current_user_workspace(),
  public.get_current_workspace_access(),
  public.create_purchase_request(text, numeric, text, text),
  public.create_purchase_order(text, text, text, text, numeric, text, numeric),
  public.accept_purchase_request_create_po(uuid, text, numeric, text, numeric),
  public.receive_purchase_order(uuid, date),
  public.delete_purchase_order(uuid),
  public.create_job_card(text, text, text, text, jsonb, numeric, numeric, numeric, numeric),
  public.update_job_card(uuid, text, text, text, text, jsonb, numeric, numeric, numeric, numeric),
  public.delete_job_card(uuid),
  public.complete_job_card(uuid),
  public.replace_product_process_plan(uuid, text[], text, uuid),
  public.assign_process_employee(uuid, uuid),
  public.start_my_assigned_process(uuid),
  public.complete_my_assigned_process(uuid, numeric, text),
  public.procure_material_or_wip(text, uuid, numeric, uuid),
  public.approve_material_request(uuid),
  public.record_dispatch(uuid, text, text, numeric, numeric),
  public.mark_employee_attendance(uuid, date, text)
to authenticated;
