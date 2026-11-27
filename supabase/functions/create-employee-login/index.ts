import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const VALID_DEPARTMENTS = ["HR", "Manufacturing", "Marketing"];
const VALID_ROLES = ["employee", "manager", "admin", "superadmin"];

function toMemberRole(role: string) {
  if (role === "superadmin") return "owner";
  if (role === "admin") return "admin";
  if (role === "manager") return "manager";
  return "member";
}

async function findAuthUserByEmail(adminClient: ReturnType<typeof createClient>, targetEmail: string) {
  const normalized = targetEmail.trim().toLowerCase();
  let page = 1;
  while (true) {
    const { data, error } = await adminClient.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(error.message);
    const users = data?.users ?? [];
    const match = users.find((candidate) => candidate.email?.toLowerCase() === normalized);
    if (match) return match;
    if (users.length < 200) return null;
    page += 1;
  }
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const authorization = request.headers.get("Authorization");
    if (!authorization) throw new Error("Sign in is required.");

    const userClient = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_ANON_KEY") ?? "",
      { global: { headers: { Authorization: authorization } } },
    );
    const { data: { user }, error: userError } = await userClient.auth.getUser();
    if (userError || !user) throw new Error("Your session is no longer valid.");

    const adminClient = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    );

    const { data: membership, error: membershipError } = await adminClient
      .from("organization_members")
      .select("organization_id, role")
      .eq("user_id", user.id)
      .limit(1)
      .maybeSingle();
    if (membershipError || !membership) throw new Error("Workspace membership not found.");

    const { data: callerEmployee } = await adminClient
      .from("employees")
      .select("department, role, login_status")
      .eq("organization_id", membership.organization_id)
      .ilike("email", user.email ?? "")
      .neq("login_status", "disabled")
      .limit(1)
      .maybeSingle();

    const isSuperAdmin = membership.role === "owner";
    const isHrManagerOrAdmin =
      callerEmployee?.department === "HR" &&
      ["manager", "admin"].includes(callerEmployee?.role ?? "");

    if (!isSuperAdmin && !isHrManagerOrAdmin) {
      throw new Error("Only HR Manager, HR Admin, or Super Admin can manage People logins.");
    }

    const body = await request.json();
    const action = String(body.action ?? "create");
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    const fullName = String(body.full_name ?? "").trim();
    const department = String(body.department ?? "").trim() || null;
    const role = VALID_ROLES.includes(body.role) ? body.role : "employee";
    const assignedProcessId = body.assigned_process_id || null;
    const memberRole = toMemberRole(role);

    if (["update", "delete"].includes(action)) {
      const employeeId = String(body.employee_id ?? "");
      if (!employeeId) throw new Error("Employee record not found.");
      const { data: existingEmployee, error: existingEmployeeError } = await adminClient
        .from("employees")
        .select("id, email, login_status")
        .eq("id", employeeId)
        .eq("organization_id", membership.organization_id)
        .maybeSingle();
      if (existingEmployeeError || !existingEmployee) throw new Error("Employee record not found.");
      if (existingEmployee.email.toLowerCase() === user.email?.toLowerCase()) {
        throw new Error("You cannot change or delete your own administrator account here.");
      }

      const employeeUser = await findAuthUserByEmail(adminClient, existingEmployee.email);

      if (action === "delete") {
        if (employeeUser) {
          const { error: deleteAuthError } = await adminClient.auth.admin.deleteUser(employeeUser.id);
          if (deleteAuthError) throw new Error(deleteAuthError.message);
        }
        const { error: deleteEmployeeError } = await adminClient
          .from("employees")
          .delete()
          .eq("id", existingEmployee.id);
        if (deleteEmployeeError) throw new Error(deleteEmployeeError.message);
        return Response.json({ success: true }, { headers: { ...corsHeaders, "Content-Type": "application/json" } });
      }

      if (!email || !fullName || (password && password.length < 8)) {
        throw new Error("Enter a name, valid work email, and a password of at least 8 characters when changing the password.");
      }
      if (role !== "superadmin" && (!department || !VALID_DEPARTMENTS.includes(department))) {
        throw new Error("Select HR, Manufacturing, or Marketing department for this role.");
      }

      let authUserId = employeeUser?.id ?? null;
      if (!authUserId) {
        if (password.length < 8) {
          throw new Error("This account has no login yet. Enter a password of at least 8 characters to activate login.");
        }
        const { data: created, error: createError } = await adminClient.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          user_metadata: { full_name: fullName },
        });
        if (createError || !created.user?.id) {
          const fallbackUser = await findAuthUserByEmail(adminClient, email);
          if (!fallbackUser) throw new Error(createError?.message ?? "Could not create login for this person.");
          authUserId = fallbackUser.id;
          const { error: repairError } = await adminClient.auth.admin.updateUserById(authUserId, {
            password,
            email_confirm: true,
            user_metadata: { full_name: fullName },
          });
          if (repairError) throw new Error(repairError.message);
        } else {
          authUserId = created.user.id;
        }
      } else {
        const authUpdate = {
          email,
          email_confirm: true,
          user_metadata: { full_name: fullName },
          ...(password ? { password } : {}),
        };
        const { error: updateAuthError } = await adminClient.auth.admin.updateUserById(authUserId, authUpdate);
        if (updateAuthError) throw new Error(updateAuthError.message);
      }

      const { error: upsertMemberError } = await adminClient
        .from("organization_members")
        .upsert(
          { organization_id: membership.organization_id, user_id: authUserId, role: memberRole },
          { onConflict: "organization_id,user_id", ignoreDuplicates: false },
        );
      if (upsertMemberError) throw new Error(upsertMemberError.message);

      const { error: updateEmployeeError } = await adminClient
        .from("employees")
        .update({
          full_name: fullName,
          email,
          department: role === "superadmin" ? null : department,
          role,
          assigned_process_id: assignedProcessId,
          login_status: "active",
        })
        .eq("id", existingEmployee.id);
      if (updateEmployeeError) throw new Error(updateEmployeeError.message);

      return Response.json({ success: true }, { headers: { ...corsHeaders, "Content-Type": "application/json" } });
    }

    if (!email || !fullName || password.length < 8) {
      throw new Error("Enter a name, work email, and password of at least 8 characters.");
    }
    if (role !== "superadmin" && (!department || !VALID_DEPARTMENTS.includes(department))) {
      throw new Error("Select HR, Manufacturing, or Marketing department for this role.");
    }

    const { data: created, error: createError } = await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName },
    });
    let employeeUserId = created.user?.id;
    if (createError || !employeeUserId) {
      const existingUser = await findAuthUserByEmail(adminClient, email);
      if (!existingUser) throw new Error(createError?.message ?? "Could not create the employee login.");
      employeeUserId = existingUser.id;
      const { error: passwordError } = await adminClient.auth.admin.updateUserById(employeeUserId, {
        password,
        email_confirm: true,
        user_metadata: { full_name: fullName },
      });
      if (passwordError) throw new Error(passwordError.message);
    }

    const { error: membershipInsertError } = await adminClient
      .from("organization_members")
      .upsert(
        {
          organization_id: membership.organization_id,
          user_id: employeeUserId,
          role: memberRole,
        },
        { onConflict: "organization_id,user_id", ignoreDuplicates: false },
      );
    if (membershipInsertError) throw new Error(membershipInsertError.message);

    const { error: employeeError } = await adminClient.from("employees").upsert(
      {
        organization_id: membership.organization_id,
        full_name: fullName,
        email,
        department: role === "superadmin" ? null : department,
        role,
        assigned_process_id: assignedProcessId,
        login_status: "active",
      },
      { onConflict: "organization_id,email" },
    );
    if (employeeError) throw new Error(employeeError.message);

    return Response.json({ success: true }, { headers: { ...corsHeaders, "Content-Type": "application/json" } });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Could not create employee login." },
      { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
