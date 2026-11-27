import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowRight,
  Boxes,
  BriefcaseBusiness,
  CircleDollarSign,
  ClipboardList,
  Factory,
  CalendarCheck,
  Eye,
  EyeOff,
  FileBarChart,
  LayoutDashboard,
  LogOut,
  PackageCheck,
  Plus,
  ReceiptIndianRupee,
  Menu,
  Settings,
  ShoppingCart,
  UserRoundCheck,
  Users,
  Warehouse,
  Workflow,
  Wrench,
  X,
} from "lucide-react";
import { getWorkspace, supabase } from "./supabase";
import "./app.css";

const departments = ["HR", "Manufacturing", "Marketing"];
const navigation = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
  { id: "purchase-orders", label: "Purchase orders", icon: ClipboardList },
  { id: "jobs", label: "Job card", icon: FileBarChart },
  { id: "inventory", label: "Inventory", icon: Warehouse },
  { id: "procurement", label: "Material procurement", icon: ShoppingCart },
  { id: "process", label: "Process", icon: Workflow },
  { id: "dispatch", label: "Dispatch", icon: PackageCheck },
  { id: "sales", label: "Sales & customers", icon: BriefcaseBusiness },
  { id: "expenses", label: "Expenses", icon: ReceiptIndianRupee },
  { id: "financial", label: "Financial data", icon: CircleDollarSign },
  { id: "people", label: "People", icon: UserRoundCheck },
  { id: "attendance", label: "Attendance", icon: CalendarCheck },
  { id: "process-builder", label: "Process builder", icon: Wrench },
];

const SEMANTIC_SYNONYMS = {
  sheet: ["sheets", "plate", "panel", "board"],
  sheets: ["sheet", "plate", "panel", "board"],
  steel: ["iron", "metal", "ms", "ss", "rod", "bar"],
  iron: ["steel", "metal", "ms"],
  metal: ["steel", "iron", "aluminum", "aluminium", "copper"],
  wood: ["ply", "plywood", "timber", "mdf"],
  cut: ["cutting", "shear", "laser", "cnc"],
  cutting: ["cut", "shear", "laser", "cnc"],
  weld: ["welding", "fabrication", "join"],
  welding: ["weld", "fabrication"],
  paint: ["painting", "coating", "powder", "finish"],
  pack: ["packing", "packaging"],
  wip: ["work in progress", "semi", "intermediate"],
  raw: ["material", "stock", "inventory"],
  kg: ["kilogram", "kilo"],
  m: ["meter", "metre"],
  l: ["litre", "liter"],
};

function expandSemanticTerms(query) {
  const words = String(query || "")
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return words.map((word) => {
    const related = SEMANTIC_SYNONYMS[word] || [];
    return [word, ...related];
  });
}

function scoreSemanticItem(item, termGroups) {
  if (!termGroups.length) return 1;
  const label = String(item.label || "").toLowerCase();
  const haystack = [item.label, item.sublabel, item.keywords]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  let score = 0;
  for (const group of termGroups) {
    const exactWord = group[0];
    if (label === exactWord) {
      score += 100;
      continue;
    }
    if (label.startsWith(exactWord)) {
      score += 45;
      continue;
    }
    const matched = group.some((variant) => haystack.includes(variant));
    if (!matched) return 0;
    score += haystack.includes(exactWord) ? 25 : 14;
  }
  return score;
}

function canAccessModule(id, { role, department }) {
  if (role === "superadmin") return true;
  if (id === "dashboard") return true;
  const isMgrOrAdmin = ["manager", "admin"].includes(role);
  if (id === "purchase-orders") {
    return (
      (department === "Manufacturing" && isMgrOrAdmin) ||
      (department === "Marketing" && isMgrOrAdmin)
    );
  }
  if (id === "jobs") return department === "Manufacturing" && isMgrOrAdmin;
  if (id === "inventory") return department === "Manufacturing" && isMgrOrAdmin;
  if (id === "procurement") return department === "Manufacturing";
  if (id === "process") return department === "Manufacturing";
  if (id === "dispatch") return department === "Manufacturing" && isMgrOrAdmin;
  if (id === "sales") {
    return (
      department === "Marketing" ||
      department === "HR" ||
      (department === "Manufacturing" && role === "manager")
    );
  }
  if (["expenses", "financial", "people", "attendance"].includes(id)) {
    return department === "HR";
  }
  if (id === "process-builder") return false;
  return false;
}

const money = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});

export default function App() {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!supabase) {
      setLoading(false);
      return undefined;
    }
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
      setLoading(false);
    });
    return () => subscription.unsubscribe();
  }, []);

  if (!supabase)
    return (
      <Notice text="Supabase is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY in Vercel." />
    );
  if (loading) return <Notice text="Connecting to your workspace…" />;
  return session ? (
    <Workspace session={session} onSignOut={() => supabase.auth.signOut()} />
  ) : (
    <AccessScreen onReady={() => setLoading(false)} />
  );
}

function Notice({ text }) {
  return <div className="center-notice">{text}</div>;
}

function AccessScreen({ onReady }) {
  const [mode, setMode] = useState("signin");
  const [form, setForm] = useState({
    company: "",
    name: "",
    email: "",
    password: "",
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const create = mode === "create";
  const update = (key) => (event) =>
    setForm({ ...form, [key]: event.target.value });

  async function submit(event) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (create) {
        if (!form.company || !form.name)
          throw new Error("Enter your company and name.");
        const { error: authError } = await supabase.auth.signUp({
          email: form.email.trim().toLowerCase(),
          password: form.password,
          options: {
            data: { company_name: form.company, full_name: form.name },
          },
        });
        if (authError) throw authError;
        await getWorkspace();
      } else {
        const { error: authError } = await supabase.auth.signInWithPassword({
          email: form.email.trim().toLowerCase(),
          password: form.password,
        });
        if (authError) throw authError;
      }
      onReady();
    } catch (err) {
      setError(err.message || "Unable to continue.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="access-page">
      <section className="access-hero">
        <div className="brand">
          <Factory /> MANUFACTURER <b>ERP</b>
        </div>
        <div>
          <p className="overline">CONNECTED OPERATIONS</p>
          <h1>
            Make every
            <br />
            operation <em>count.</em>
          </h1>
          <p>
            One workspace for production, materials, purchasing, and delivery.
          </p>
        </div>
        <div className="hero-points">
          <span>✓ One source of operational truth</span>
          <span>✓ Secure company workspaces</span>
          <span>✓ Built for growing manufacturers</span>
        </div>
      </section>
      <section className="access-form">
        <div className="form-card">
          <div className="auth-tabs">
            <button
              className={!create ? "selected" : ""}
              onClick={() => setMode("signin")}
            >
              Sign in
            </button>
            <button
              className={create ? "selected" : ""}
              onClick={() => setMode("create")}
            >
              Create workspace
            </button>
          </div>
          <p className="overline">
            {create ? "START FOR FREE" : "SECURE ACCESS"}
          </p>
          <h2>{create ? "Set up your company" : "Welcome back"}</h2>
          <p className="subtext">
            {create
              ? "Create a private home for your operations."
              : "Sign in to your manufacturing workspace."}
          </p>
          <form onSubmit={submit}>
            {create && (
              <>
                <Field
                  label="Company name"
                  value={form.company}
                  onChange={update("company")}
                  placeholder="Your company name"
                />
                <Field
                  label="Your full name"
                  value={form.name}
                  onChange={update("name")}
                  placeholder="Your name"
                />
              </>
            )}
            <Field
              label="Work email"
              type="email"
              value={form.email}
              onChange={update("email")}
              placeholder="name@company.com"
            />
            <PasswordField
              value={form.password}
              onChange={update("password")}
              placeholder={create ? "Create a password" : "Enter your password"}
            />
            {error && <p className="form-error">{error}</p>}
            <button className="primary-button" disabled={busy}>
              {busy ? "Please wait…" : create ? "Create workspace" : "Sign in"}
              <ArrowRight size={17} />
            </button>
          </form>
        </div>
      </section>
    </main>
  );
}

function Field({ label, type = "text", ...props }) {
  if (type === "unit")
    return (
      <label className="field">
        <span>{label}</span>
        <select required {...props}>
          <option value="">Select unit</option>
          {[
            "Sheets",
            "Nos",
            "Pieces",
            "Centimeter",
            "Meter",
            "Kilogram",
            "Gram",
            "Tons",
            "Litre",
            "ML",
          ].map((unit) => (
            <option key={unit} value={unit}>
              {unit}
            </option>
          ))}
        </select>
      </label>
    );
  if (type === "department")
    return (
      <label className="field">
        <span>{label}</span>
        <select required {...props}>
          <option value="">Select department</option>
          {departments.map((department) => (
            <option key={department}>{department}</option>
          ))}
        </select>
      </label>
    );
  return (
    <label className="field">
      <span>{label}</span>
      <input required type={type} {...(type === "number" ? { step: "any" } : {})} {...props} />
    </label>
  );
}
function SemanticSearchSelect({
  label,
  placeholder = "Search...",
  items,
  selectedId = "",
  textValue = "",
  allowCustom = false,
  onSelect,
  onTextChange,
  emptyText = "No matching items found.",
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(textValue);
  const containerRef = useRef(null);

  useEffect(() => {
    if (allowCustom) {
      setQuery(textValue);
    } else if (selectedId) {
      const found = items.find((item) => item.id === selectedId);
      setQuery(found ? found.label : "");
    } else {
      setQuery("");
    }
  }, [selectedId, textValue, allowCustom, items]);

  useEffect(() => {
    const close = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const ranked = useMemo(() => {
    const termGroups = expandSemanticTerms(query);
    return items
      .map((item) => ({ item, score: scoreSemanticItem(item, termGroups) }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 20)
      .map(({ item }) => item);
  }, [items, query]);

  const exactMatch = items.some(
    (item) => item.label.trim().toLowerCase() === query.trim().toLowerCase(),
  );

  return (
    <div className="field semantic-select" ref={containerRef}>
      <span>{label}</span>
      <input
        value={query}
        placeholder={placeholder}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          const next = event.target.value;
          setQuery(next);
          setOpen(true);
          if (allowCustom && onTextChange) onTextChange(next);
          if (!allowCustom && !next.trim()) onSelect(null);
        }}
      />
      {open && (
        <div className="semantic-dropdown">
          {ranked.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`semantic-option ${selectedId === item.id ? "selected" : ""}`}
              onClick={() => {
                setQuery(item.label);
                setOpen(false);
                onSelect(item);
              }}
            >
              <strong>{item.label}</strong>
              {item.sublabel && <small>{item.sublabel}</small>}
            </button>
          ))}
          {allowCustom && query.trim() && !exactMatch && (
            <button
              type="button"
              className="semantic-option semantic-custom"
              onClick={() => {
                setOpen(false);
                onSelect({ id: null, label: query.trim(), isNew: true });
              }}
            >
              <strong>Add new item: “{query.trim()}”</strong>
              <small>Will be added as a new item to inventory on receipt</small>
            </button>
          )}
          {!ranked.length && !(allowCustom && query.trim()) && (
            <div className="semantic-empty">{emptyText}</div>
          )}
        </div>
      )}
    </div>
  );
}
function PasswordField({ value, onChange, placeholder, error = "", required = true, label = "Password" }) {
  const [visible, setVisible] = useState(false);
  return (
    <label className={`field ${error ? "field-invalid" : ""}`}>
      <span>{label}</span>
      <span className="password-input">
        <input
          required={required}
          aria-invalid={Boolean(error)}
          type={visible ? "text" : "password"}
          value={value}
          onChange={onChange}
          placeholder={placeholder}
        />
        <button
          type="button"
          onClick={() => setVisible(!visible)}
          aria-label={visible ? "Hide password" : "Show password"}
          title={visible ? "Hide password" : "Show password"}
        >
          {visible ? <EyeOff size={19} /> : <Eye size={19} />}
        </button>
      </span>
      {error && <small className="field-error">{error}</small>}
    </label>
  );
}

function Workspace({ session, onSignOut }) {
  const [active, setActive] = useState("dashboard");
  const [workspace, setWorkspace] = useState(null);
  const [products, setProducts] = useState([]);
  const [materials, setMaterials] = useState([]);
  const [sales, setSales] = useState([]);
  const [purchaseOrders, setPurchaseOrders] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [materialRequests, setMaterialRequests] = useState([]);
  const [dispatches, setDispatches] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [processDefinitions, setProcessDefinitions] = useState([]);
  const [attendance, setAttendance] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [bomItems, setBomItems] = useState([]);
  const [bomPurchaseRequests, setBomPurchaseRequests] = useState([]);
  const [processAssignments, setProcessAssignments] = useState([]);
  const [workInProgress, setWorkInProgress] = useState([]);
  const [error, setError] = useState("");
  const [subscriptionBlocked, setSubscriptionBlocked] = useState(false);
  const [platformAdmin, setPlatformAdmin] = useState(false);
  const [workspaceLoading, setWorkspaceLoading] = useState(true);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const savingRef = useRef(false);

  async function load() {
    try {
      const current = await getWorkspace();
      setWorkspace(current);
      const { data: isPlatformAdmin } = await supabase.rpc(
        "is_platform_administrator",
      );
      setPlatformAdmin(Boolean(isPlatformAdmin));
      const expiresAt = current.accessEndsAt
        ? new Date(current.accessEndsAt).getTime()
        : 0;
      if (
        !isPlatformAdmin &&
        (!["trial", "active"].includes(current.subscriptionStatus) ||
          (expiresAt && expiresAt <= Date.now()))
      ) {
        setSubscriptionBlocked(true);
        return;
      }
      const [
        productResult,
        materialResult,
        salesResult,
        orderResult,
        expenseResult,
        requestResult,
        dispatchResult,
        employeeResult,
        processResult,
        attendanceResult,
        jobResult,
        bomResult,
        bomPurchaseRequestResult,
        processAssignmentResult,
        workInProgressResult,
      ] = await Promise.all([
        supabase
          .from("products")
          .select("*")
          .eq("organization_id", current.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("raw_materials")
          .select("*")
          .eq("organization_id", current.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("sales")
          .select("*")
          .eq("organization_id", current.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("purchase_orders")
          .select("*")
          .eq("organization_id", current.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("expenses")
          .select("*")
          .eq("organization_id", current.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("material_requests")
          .select("*, raw_materials(name, unit)")
          .eq("organization_id", current.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("dispatches")
          .select("*, products(name)")
          .eq("organization_id", current.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("employees")
          .select("*")
          .eq("organization_id", current.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("process_definitions")
          .select("*, products(name)")
          .eq("organization_id", current.id)
          .order("created_at"),
        supabase
          .from("attendance")
          .select("*")
          .eq("organization_id", current.id)
          .order("attendance_date", { ascending: false }),
        supabase
          .from("jobs")
          .select("*")
          .eq("organization_id", current.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("job_bom_items")
          .select("*")
          .eq("organization_id", current.id)
          .order("created_at"),
        supabase
          .from("bom_purchase_requests")
          .select("*, jobs(job_name)")
          .eq("organization_id", current.id)
          .order("created_at", { ascending: false }),
        supabase
          .from("process_work_assignments")
          .select("*, products(name), process_definitions(name), employees(full_name)")
          .eq("organization_id", current.id)
          .order("assigned_at", { ascending: false }),
        supabase
          .from("work_in_progress")
          .select("*, products(name), process_definitions(name), employees(full_name)")
          .eq("organization_id", current.id)
          .order("completed_at", { ascending: false }),
      ]);
      if (
        productResult.error ||
        materialResult.error ||
        salesResult.error ||
        orderResult.error ||
        expenseResult.error ||
        requestResult.error ||
        dispatchResult.error ||
        employeeResult.error ||
        processResult.error ||
        attendanceResult.error ||
        jobResult.error ||
        bomResult.error ||
        bomPurchaseRequestResult.error ||
        processAssignmentResult.error
        || workInProgressResult.error
      )
        throw (
          productResult.error ||
          materialResult.error ||
          salesResult.error ||
          orderResult.error ||
          expenseResult.error ||
          requestResult.error ||
          dispatchResult.error ||
          employeeResult.error ||
          processResult.error ||
          attendanceResult.error ||
          jobResult.error ||
          bomResult.error ||
          bomPurchaseRequestResult.error ||
          processAssignmentResult.error
          || workInProgressResult.error
        );
      setProducts(productResult.data);
      setMaterials(materialResult.data);
      setSales(salesResult.data);
      setPurchaseOrders(orderResult.data);
      setExpenses(expenseResult.data);
      setMaterialRequests(requestResult.data);
      setDispatches(dispatchResult.data);
      setEmployees(employeeResult.data);
      setProcessDefinitions(processResult.data);
      setAttendance(attendanceResult.data);
      setJobs(jobResult.data);
      setBomItems(bomResult.data);
      setBomPurchaseRequests(bomPurchaseRequestResult.data);
      setProcessAssignments(processAssignmentResult.data);
      setWorkInProgress(workInProgressResult.data);
    } catch (err) {
      setError(err.message || "Could not load workspace data.");
    } finally {
      setWorkspaceLoading(false);
    }
  }
  useEffect(() => {
    load();
  }, []);

  const stats = useMemo(
    () => ({
      stock: products.reduce((n, row) => n + Number(row.stock), 0),
      materials: materials.reduce((n, row) => n + Number(row.stock), 0),
      sales: dispatches.reduce((n, row) => n + Number(row.cost || 0), 0),
      expenses: expenses.reduce((n, row) => n + Number(row.amount), 0),
    }),
    [products, materials, dispatches, expenses],
  );

  if (subscriptionBlocked)
    return <SubscriptionEnded workspace={workspace} onSignOut={onSignOut} />;
  if (workspaceLoading) return <Notice text="Loading your workspace…" />;
  if (!workspace)
    return (
      <main className="subscription-blocked">
        <Factory size={34} />
        <p className="overline">WORKSPACE SETUP NEEDED</p>
        <h1>We couldn’t load this workspace.</h1>
        <p>
          {error || "Run the latest Supabase SQL migration, then try again."}
        </p>
        <button className="primary-button" onClick={onSignOut}>
          Sign out
        </button>
      </main>
    );

  async function addRecord(table, values) {
    if (savingRef.current) return null;
    savingRef.current = true;
    const { data, error: insertError } = await supabase
      .from(table)
      .insert({ ...values, organization_id: workspace.id })
      .select()
      .single();
    if (insertError) {
      setError(insertError.message);
      savingRef.current = false;
      return null;
    }
    const optimisticRow = { ...data };
    if (table === "material_requests") optimisticRow.raw_materials = materials.find((material) => material.id === data.raw_material_id);
    if (table === "products") setProducts((current) => [optimisticRow, ...current]);
    if (table === "jobs") setJobs((current) => [optimisticRow, ...current]);
    if (table === "job_bom_items") setBomItems((current) => [optimisticRow, ...current]);
    if (table === "expenses") setExpenses((current) => [optimisticRow, ...current]);
    if (table === "material_requests") setMaterialRequests((current) => [optimisticRow, ...current]);
    if (table === "attendance") setAttendance((current) => [optimisticRow, ...current]);
    // Refresh in the background for related totals and joins. Do not keep the
    // user waiting for every ERP table to reload before showing their new row.
    void load();
    savingRef.current = false;
    return data;
  }
  const currentEmployee = employees.find(
    (employee) =>
      employee.email?.toLowerCase() === session.user.email?.toLowerCase(),
  );
  const role = workspace?.role || currentEmployee?.role || "employee";
  const department = workspace?.department || currentEmployee?.department || null;
  const visibleNavigation = [
    ...navigation.filter((item) => canAccessModule(item.id, { role, department })),
    ...(platformAdmin
      ? [
          {
            id: "platform-admin",
            label: "Platform admin",
            icon: Settings,
            platform: true,
          },
        ]
      : []),
  ];
  const currentActive =
    active === "platform-admin"
      ? platformAdmin
        ? "platform-admin"
        : "dashboard"
      : canAccessModule(active, { role, department })
        ? active
        : "dashboard";
  const title =
    currentActive === "platform-admin"
      ? "Platform administrator"
      : navigation.find((item) => item.id === currentActive)?.label || "Dashboard";

  const run = async (action) => {
    if (savingRef.current) return false;
    savingRef.current = true;
    try {
      setError("");
      await action();
      void load();
      return true;
    } catch (err) {
      setError(err.message || "Operation failed.");
      return false;
    } finally {
      savingRef.current = false;
    }
  };
  return (
    <div className="erp-shell">
      {navigationOpen && (
        <button
          className="sidebar-backdrop"
          aria-label="Close navigation"
          onClick={() => setNavigationOpen(false)}
        />
      )}
      <aside className={`erp-sidebar ${navigationOpen ? "sidebar-open" : ""}`}>
        <div className="brand">
          <Factory /> MANUFACTURER <b>ERP</b>
          <button
            className="sidebar-close"
            aria-label="Close navigation"
            onClick={() => setNavigationOpen(false)}
          >
            <X size={20} />
          </button>
        </div>
        <p className="workspace-label">
          {workspace?.name || "Loading workspace"} · {department ? `${department} ` : ""}{role}
        </p>
        <nav>
          {visibleNavigation.map(({ id, label, icon: Icon, platform }) => (
            <button
              key={id}
              className={`${currentActive === id ? "nav-active" : ""} ${platform ? "nav-platform" : ""}`}
              onClick={() => {
                setActive(id);
                setNavigationOpen(false);
              }}
              title={label}
            >
              <Icon size={18} />
              {label}
              {platform && <small>PLATFORM ADMIN</small>}
            </button>
          ))}
        </nav>
        <SupportContact workspace={workspace} />
        <button className="logout" onClick={onSignOut}>
          <LogOut size={17} />
          Sign out
        </button>
      </aside>
      <main className="erp-content">
        <header>
          <div className="page-heading">
            <button
              className="mobile-menu"
              aria-label="Open navigation"
              onClick={() => setNavigationOpen(true)}
            >
              <Menu size={22} />
            </button>
            <div>
              <p className="overline">OPERATIONS CENTER</p>
              <h1>{title}</h1>
            </div>
          </div>
          <span className="user-pill">{session.user.email}</span>
        </header>
        {error && <p className="app-error">{error}</p>}
        <Module
          active={currentActive}
          role={role}
          department={department}
          platformAdmin={platformAdmin}
          stats={stats}
          products={products}
          materials={materials}
          sales={sales}
          purchaseOrders={purchaseOrders}
          expenses={expenses}
          materialRequests={materialRequests}
          dispatches={dispatches}
          employees={employees}
          processDefinitions={processDefinitions}
          attendance={attendance}
          jobs={jobs}
          bomItems={bomItems}
          bomPurchaseRequests={bomPurchaseRequests}
          processAssignments={processAssignments}
          workInProgress={workInProgress}
          currentEmployee={currentEmployee}
          workspaceId={workspace?.id}
          addRecord={addRecord}
          run={run}
        />
      </main>
    </div>
  );
}

function Module({
  active,
  role,
  department,
  platformAdmin,
  stats,
  products,
  materials,
  sales,
  purchaseOrders,
  expenses,
  materialRequests,
  dispatches,
  employees,
  processDefinitions,
  attendance,
  jobs,
  bomItems,
  bomPurchaseRequests,
  processAssignments,
  workInProgress,
  currentEmployee,
  workspaceId,
  addRecord,
  run,
}) {
  if (active === "dashboard")
    return (
      <>
        <div className="stat-grid">
          <Stat
            label="Finished goods"
            value={products.length}
            icon={<Boxes />}
          />
          <Stat
            label="Product stock"
            value={stats.stock}
            icon={<PackageCheck />}
          />
          <Stat
            label="Raw material units"
            value={stats.materials}
            icon={<Warehouse />}
          />
          <Stat
            label="Recorded sales"
            value={money.format(stats.sales)}
            icon={<ClipboardList />}
          />
        </div>
        <section className="panel">
          <h3>Operational overview</h3>
          <p>
            Your cloud workspace is ready. Add inventory, materials, and sales
            records to begin tracking your factory operations.
          </p>
        </section>
      </>
    );
  if (active === "purchase-orders")
    return (
      <PurchaseOrders
        rows={purchaseOrders}
        purchaseRequests={bomPurchaseRequests}
        materials={materials}
        role={role}
        department={department}
        onCreateRequest={(values) =>
          run(async () => {
            const { error } = await supabase.rpc("create_purchase_request", {
              material: values.material,
              material_quantity: Number(values.material_quantity),
              material_unit: values.material_unit,
              request_notes: values.notes || null,
            });
            if (error) throw error;
          })
        }
        onAcceptRequest={(requestId, values) =>
          run(async () => {
            const { error } = await supabase.rpc(
              "accept_purchase_request_create_po",
              {
                request_id: requestId,
                supplier: values.supplier,
                material_quantity: Number(values.material_quantity),
                material_unit: values.material_unit,
                material_unit_cost: Number(values.material_unit_cost),
              },
            );
            if (error) throw error;
          })
        }
        onSave={(values, editingId) =>
          run(async () => {
            const { error } = await supabase.rpc(
              editingId ? "update_purchase_order" : "create_purchase_order",
              editingId
                ? { order_id: editingId, ...values, po_number: "" }
                : { ...values, po_number: "" },
            );
            if (error) throw error;
          })
        }
        onDelete={(orderId) =>
          run(async () => {
            const { error } = await supabase.rpc("delete_purchase_order", {
              order_id: orderId,
            });
            if (error) throw error;
          })
        }
        onReceive={(orderId, deliveredOn) =>
          run(async () => {
            const { error } = await supabase.rpc("receive_purchase_order", {
              order_id: orderId,
              delivered_on: deliveredOn,
            });
            if (error) throw error;
          })
        }
      />
    );
  if (active === "jobs")
    return (
      <JobsModule
        jobs={jobs}
        bomItems={bomItems}
        materials={materials}
        run={run}
        role={role}
        department={department}
        workspaceId={workspaceId}
      />
    );
  if (active === "inventory")
    return (
      <>
        <RecordModule
          title="Raw materials"
          sectionTitle="Raw materials"
          description="Updated only when a Purchase Order is received by Manufacturing Manager or Admin."
          rows={materials}
          empty="No raw materials received from purchase orders yet."
          fields={[]}
          onAdd={() => null}
          columns={["name", "stock", "unit", "last_delivered_at"]}
          readOnly
        />
        <WorkInProgressModule rows={workInProgress} />
        <RecordModule
          title="Finished goods"
          sectionTitle="Finished goods"
          description="Created through Manufacturing Process completion or Job Card completion."
          rows={products}
          empty="No finished goods recorded."
          fields={[]}
          onAdd={() => null}
          columns={["name", "stock"]}
          readOnly
        />
      </>
    );
  if (active === "procurement")
    return (
      <MaterialProcurement
        role={role}
        department={department}
        materials={materials}
        workInProgress={workInProgress}
        requests={materialRequests}
        onProcure={(values) =>
          run(async () => {
            const { error } = await supabase.rpc("procure_material_or_wip", {
              target_type: values.target_type,
              target_id: values.target_id,
              req_quantity: Number(values.quantity),
              assignment_id: values.assignment_id || null,
            });
            if (error) throw error;
          })
        }
        onApprove={(id) =>
          run(async () => {
            const { error } = await supabase.rpc("approve_material_request", {
              request_id: id,
            });
            if (error) throw error;
          })
        }
        onRelease={(id) =>
          run(async () => {
            const { error } = await supabase.rpc("release_material_request", {
              request_id: id,
            });
            if (error) throw error;
          })
        }
        onDelete={(id) =>
          run(async () => {
            const { error } = await supabase
              .from("material_requests")
              .delete()
              .eq("id", id)
              .eq("status", "requested");
            if (error) throw error;
          })
        }
      />
    );
  if (active === "process")
    return (
      <ProductionModule
        products={products}
        processes={processDefinitions}
        employees={employees}
        assignments={processAssignments}
        role={role}
        department={department}
        assignedProcess={
          currentEmployee?.assigned_process_id
            ? processDefinitions.find(
                (process) => process.id === currentEmployee.assigned_process_id,
              )
            : null
        }
        employee={currentEmployee}
        onStartAssignment={(assignmentId) =>
          run(async () => {
            const { error } = await supabase.rpc("start_my_assigned_process", {
              work_assignment_id: assignmentId,
            });
            if (error) throw error;
          })
        }
        onCompleteAssignment={(assignmentId, outputQuantity, customName) =>
          run(async () => {
            const { error } = await supabase.rpc("complete_my_assigned_process", {
              work_assignment_id: assignmentId,
              output_quantity: Number(outputQuantity),
              custom_name: customName || null,
            });
            if (error) throw error;
          })
        }
        onAssignProcess={(employeeId, processId) =>
          run(async () => {
            const { error } = await supabase.rpc("assign_process_employee", {
              target_process_id: processId,
              target_employee_id: employeeId || null,
            });
            if (error) throw error;
          })
        }
      />
    );
  if (active === "dispatch")
    return (
      <DispatchModule
        products={products}
        rows={dispatches}
        onDispatch={(data) =>
          run(async () => {
            const { error } = await supabase.rpc("record_dispatch", {
              product_uuid: data.product_id,
              customer: data.customer_name,
              dispatch_ref: data.dispatch_number,
              dispatch_quantity: Number(data.quantity),
              dispatch_cost: Number(data.cost || 0),
            });
            if (error) throw error;
          })
        }
      />
    );
  if (active === "sales") return <SalesHistory rows={dispatches} />;
  if (active === "expenses")
    return (
      <ExpenseModule
        rows={expenses}
        onAdd={(data) =>
          addRecord("expenses", {
            ...data,
            amount: Number(data.amount),
            recorded_at: new Date(data.recorded_at).toISOString(),
          })
        }
      />
    );
  if (active === "financial")
    return <FinancialModule stats={stats} purchaseOrders={purchaseOrders} />;
  if (active === "people")
    return (
      <PeopleModule
        rows={employees}
        role={role}
        department={department}
        onCreateLogin={(data) =>
          run(async () => {
            const { data: result, error } = await supabase.functions.invoke(
              "create-employee-login",
              { body: data },
            );
            if (error) {
              const response = error.context;
              if (response instanceof Response) {
                const detail = await response.json().catch(() => null);
                if (detail?.error) throw new Error(detail.error);
              }
              throw error;
            }
            if (result?.error) throw new Error(result.error);
          })
        }
      />
    );
  if (active === "attendance")
    return (
      <AttendanceModule
        employees={employees}
        role={role}
        department={department}
        rows={attendance}
        onMark={({ employeeId, date, status }) =>
          run(async () => {
            const { error } = await supabase.rpc("mark_employee_attendance", {
              target_employee_id: employeeId,
              target_date: date,
              attendance_status: status,
            });
            if (error) throw error;
          })
        }
      />
    );
  if (active === "platform-admin" && platformAdmin) return <PlatformAdmin />;
  if (active === "process-builder" && role === "superadmin")
    return (
      <ProcessBuilder
        products={products}
        employees={employees}
        onAddProduct={(data) => addRecord("products", data)}
        onSavePlan={(productId, steps, materialMode, managerId) =>
          run(async () => {
            const { error } = await supabase.rpc(
              "replace_product_process_plan",
              {
                target_product_id: productId,
                process_names: steps.map((step) => step.name.trim()),
                fetch_mode: materialMode,
                target_manager_id: managerId || null,
              },
            );
            if (error) throw error;
          })
        }
      />
    );
  return (
    <OperationalModule
      icon={<Settings />}
      title="Workspace settings"
      description="Configure your company workspace and operational preferences."
      steps={["Organization profile", "Access control", "Data preferences"]}
    />
  );
}

function OperationalModule({ icon, title, description, steps }) {
  return (
    <section className="panel operational-module">
      <span className="module-icon">{icon}</span>
      <h3>{title}</h3>
      <p>{description}</p>
      <div className="process-steps">
        {steps.map((step, index) => (
          <span key={step}>
            <b>{index + 1}</b>
            {step}
          </span>
        ))}
      </div>
    </section>
  );
}
function SupportContact({ workspace }) {
  const subject = encodeURIComponent(
    `Manufacturer ERP support — ${workspace?.name || "workspace"}`,
  );
  const body = encodeURIComponent(
    `Hello, I need help with ${workspace?.name || "my Manufacturer ERP workspace"}.`,
  );
  if (!workspace?.supportEmail && !workspace?.supportPhone) return null;
  return (
    <div className="sidebar-support">
      <span>Need help?</span>
      {workspace.supportEmail && (
        <a
          href={`mailto:${workspace.supportEmail}?subject=${subject}&body=${body}`}
        >
          Contact support
        </a>
      )}
      {workspace.supportPhone && (
        <a href={`tel:${workspace.supportPhone.replace(/\s/g, "")}`}>
          {workspace.supportPhone}
        </a>
      )}
    </div>
  );
}
function PlatformAdmin() {
  const [customers, setCustomers] = useState([]);
  const [events, setEvents] = useState([]);
  const [eventLimit, setEventLimit] = useState(10);
  const [selected, setSelected] = useState("");
  const [days, setDays] = useState("30");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [message, setMessage] = useState("");
  const load = async () => {
    const [
      { data: customerRows, error: customerError },
      { data: eventRows, error: eventError },
      { data: settingsRows, error: settingsError },
    ] = await Promise.all([
      supabase.rpc("get_platform_customers"),
      supabase.rpc("get_platform_access_events"),
      supabase.rpc("get_platform_support_settings"),
    ]);
    if (customerError || eventError || settingsError) {
      setMessage((customerError || eventError || settingsError).message);
      return;
    }
    setCustomers(customerRows || []);
    setEvents(eventRows || []);
    setEventLimit(10);
    setContactEmail(settingsRows?.[0]?.support_email || "");
    setContactPhone(settingsRows?.[0]?.support_phone || "");
  };
  useEffect(() => {
    load();
  }, []);
  const renew = async () => {
    if (!selected) {
      setMessage("Select a customer workspace first.");
      return;
    }
    const { error } = await supabase.rpc("set_customer_subscription", {
      target_organization_id: selected,
      access_days: Number(days),
    });
    if (error) {
      setMessage(error.message);
      return;
    }
    setMessage("Subscription updated successfully.");
    load();
  };
  const saveSupport = async () => {
    const { error } = await supabase.rpc("update_platform_support_settings", {
      contact_email: contactEmail,
      contact_phone: contactPhone,
    });
    if (error) {
      setMessage(error.message);
      return;
    }
    setMessage("Global support contact saved for every customer.");
  };
  const suspend = async () => {
    if (!selected) return;
    const { error } = await supabase.rpc("suspend_customer_subscription", {
      target_organization_id: selected,
    });
    if (error) {
      setMessage(error.message);
      return;
    }
    setMessage("Customer access has been suspended.");
    load();
  };
  const visibleEvents = events.slice(0, eventLimit);
  return (
    <>
      <div className="module-heading">
        <div>
          <h2>Customer subscriptions</h2>
          <p>Manage all customer access and one shared support contact.</p>
        </div>
      </div>
      <section className="panel admin-controls">
        <Field
          label="Global support email"
          type="email"
          value={contactEmail}
          onChange={(event) => setContactEmail(event.target.value)}
        />
        <Field
          label="Global support phone"
          value={contactPhone}
          onChange={(event) => setContactPhone(event.target.value)}
        />
        <button className="primary-button compact" onClick={saveSupport}>
          Save global support
        </button>
      </section>
      <section className="panel admin-controls">
        <label className="field">
          <span>Customer workspace</span>
          <select
            value={selected}
            onChange={(event) => setSelected(event.target.value)}
          >
            <option value="">Select customer</option>
            {customers.map((customer) => (
              <option
                key={customer.organization_id}
                value={customer.organization_id}
              >
                {customer.organization_name} — {customer.owner_email} —{" "}
                {customer.status}
              </option>
            ))}
          </select>
        </label>
        <Field
          label="Paid access duration (days)"
          type="number"
          value={days}
          onChange={(event) => setDays(event.target.value)}
        />
        <button className="primary-button compact" onClick={renew}>
          Mark paid / renew
        </button>
        <button className="danger-button" onClick={suspend}>
          Suspend access
        </button>
        {message && <p className="builder-note">{message}</p>}
      </section>
      <section className="panel table-panel">
        <h3>Customer workspaces</h3>
        <table>
          <thead>
            <tr>
              <th>Company</th>
              <th>Owner</th>
              <th>Status</th>
              <th>Access ends</th>
              <th>Last renewed</th>
            </tr>
          </thead>
          <tbody>
            {customers.map((customer) => (
              <tr key={customer.organization_id}>
                <td>{customer.organization_name}</td>
                <td>{customer.owner_email}</td>
                <td>{customer.status}</td>
                <td>
                  {customer.access_ends_at
                    ? new Date(customer.access_ends_at).toLocaleString("en-IN")
                    : "—"}
                </td>
                <td>
                  {customer.last_renewed_at
                    ? new Date(customer.last_renewed_at).toLocaleString("en-IN")
                    : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="panel table-panel">
        <h3>Recent EXE / web access</h3>
        <table>
          <thead>
            <tr>
              <th>Date & time</th>
              <th>Company</th>
              <th>User</th>
              <th>Event</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {visibleEvents.map((event, index) => (
              <tr key={`${event.occurred_at}-${index}`}>
                <td>{new Date(event.occurred_at).toLocaleString("en-IN")}</td>
                <td>{event.organization_name}</td>
                <td>{event.user_email}</td>
                <td>{event.event_type}</td>
                <td>{event.subscription_status}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="access-pagination">
          {events.length > eventLimit && (
            <button
              className="row-action"
              onClick={() => setEventLimit((limit) => limit + 10)}
            >
              Show 10 more
            </button>
          )}
          {eventLimit > 10 && (
            <button className="row-action" onClick={() => setEventLimit(10)}>
              Show less
            </button>
          )}
        </div>
      </section>
    </>
  );
}
function SubscriptionEnded({ workspace, onSignOut }) {
  const subject = encodeURIComponent(
    `Manufacturer ERP renewal request — ${workspace?.name || "workspace"}`,
  );
  const body = encodeURIComponent(
    `Hello, I would like to renew access to ${workspace?.name || "my Manufacturer ERP workspace"}.`,
  );
  return (
    <main className="subscription-blocked">
      <Factory size={34} />
      <p className="overline">SUBSCRIPTION REQUIRED</p>
      <h1>Your trial or subscription has ended.</h1>
      <p>
        Your ERP records remain safely stored. Renew access to continue using
        the same workspace and data.
      </p>
      {workspace?.supportEmail ? (
        <a
          className="primary-button"
          href={`mailto:${workspace.supportEmail}?subject=${subject}&body=${body}`}
        >
          Contact support for renewal
        </a>
      ) : (
        <p className="subscription-contact">
          Contact your Manufacturer ERP provider to renew this workspace.
        </p>
      )}
      {workspace?.supportPhone && (
        <p className="subscription-contact">
          Support: {workspace.supportPhone}
        </p>
      )}
      <button className="subscription-signout" onClick={onSignOut}>
        Sign out
      </button>
    </main>
  );
}
function JobsModule({
  jobs,
  bomItems,
  materials,
  run,
  role,
  department,
  workspaceId,
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [jobSearch, setJobSearch] = useState("");
  const [editing, setEditing] = useState(null);
  const [designImages, setDesignImages] = useState([]);
  const [imageInputKey, setImageInputKey] = useState(0);
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const canManageJobs =
    role === "superadmin" ||
    (department === "Manufacturing" && ["admin", "manager"].includes(role));
  const sheetsMaterial = materials.find(
    (item) => item.name?.trim().toLowerCase() === "sheets",
  );
  const availableSheets = Number(sheetsMaterial?.stock || 0);
  const [job, setJob] = useState({
    job_name: "",
    customer_name: "",
    design_requirements: "",
    height: "",
    breadth: "",
    length: "",
    sheet_count: "",
  });
  const [bom, setBom] = useState({
    material_name: "",
    planned_quantity: "",
    unit: "",
  });
  const clearJobForm = () => {
    setEditing(null);
    setJob({
      job_name: "",
      customer_name: "",
      design_requirements: "",
      height: "",
      breadth: "",
      length: "",
      sheet_count: "",
    });
    setDesignImages([]);
    setImageInputKey((current) => current + 1);
  };
  const existingImageUrls = editing
    ? Array.isArray(editing.design_image_urls)
      ? editing.design_image_urls
      : editing.design_image_url
        ? [editing.design_image_url]
        : []
    : [];
  const createJob = async (event) => {
    event.preventDefault();
    if (saving || !canManageJobs) return;
    if (designImages.some((image) => !image.type.startsWith("image/"))) {
      setFormError("Upload only image files for the design requirement.");
      return;
    }
    if (designImages.some((image) => image.size > 5 * 1024 * 1024)) {
      setFormError("Each design image must be 5 MB or smaller.");
      return;
    }
    setSaving(true);
    setFormError("");
    const designImageUrls = [];
    for (const designImage of designImages) {
      const safeName = designImage.name.replace(/[^a-zA-Z0-9._-]/g, "-");
      const path = `${workspaceId}/${crypto.randomUUID()}-${safeName}`;
      const { error: uploadError } = await supabase.storage
        .from("job-designs")
        .upload(path, designImage, { contentType: designImage.type });
      if (uploadError) {
        setFormError(uploadError.message || "Could not upload the design images.");
        setSaving(false);
        return;
      }
      designImageUrls.push(
        supabase.storage.from("job-designs").getPublicUrl(path).data.publicUrl,
      );
    }
    const allImages = [...existingImageUrls, ...designImageUrls];
    const saved = editing
      ? await run(async () => {
          const { error } = await supabase.rpc("update_job_card", {
            p_job_id: editing.id,
            p_job_name: job.job_name,
            p_customer_name: job.customer_name || null,
            p_design_requirements: job.design_requirements || null,
            p_design_image_url: allImages[0] || null,
            p_design_image_urls: allImages,
            p_height: Number(job.height || 0),
            p_breadth: Number(job.breadth || 0),
            p_length: Number(job.length || 0),
            p_sheet_count: Number(job.sheet_count || 0),
          });
          if (error) throw error;
        })
      : await run(async () => {
          const { error } = await supabase.rpc("create_job_card", {
            p_job_name: job.job_name,
            p_customer_name: job.customer_name || null,
            p_design_requirements: job.design_requirements || null,
            p_design_image_url: allImages[0] || null,
            p_design_image_urls: allImages,
            p_height: Number(job.height || 0),
            p_breadth: Number(job.breadth || 0),
            p_length: Number(job.length || 0),
            p_sheet_count: Number(job.sheet_count || 0),
          });
          if (error) throw error;
        });
    if (saved) {
      setOpen(false);
      clearJobForm();
    }
    setSaving(false);
  };
  const editJob = (item) => {
    setEditing(item);
    setJob({
      job_name: item.job_name || "",
      customer_name: item.customer_name || "",
      design_requirements: item.design_requirements || "",
      height: item.height ?? "",
      breadth: item.breadth ?? "",
      length: item.length ?? "",
      sheet_count: item.sheet_count ?? "",
    });
    setDesignImages([]);
    setImageInputKey((current) => current + 1);
    setFormError("");
    setOpen(true);
  };
  const deleteJob = async (item) => {
    if (
      !window.confirm(
        `Delete job card ${item.job_name}? Its BOM items will also be deleted.`,
      )
    )
      return;
    const deleted = await run(async () => {
      const { error } = await supabase.rpc("delete_job_card", {
        p_job_id: item.id,
      });
      if (error) throw error;
    });
    if (deleted) {
      if (selected === item.id) setSelected("");
      if (editing?.id === item.id) {
        setOpen(false);
        clearJobForm();
      }
    }
  };
  const completeJob = async (item) => {
    if (
      !window.confirm(
        `Mark job card "${item.job_name}" as completed? This deducts its BOM items from Raw Materials and adds quantity 1 "${item.job_name}" to Finished Goods.`,
      )
    )
      return;
    await run(async () => {
      const { error } = await supabase.rpc("complete_job_card", {
        p_job_id: item.id,
      });
      if (error) throw error;
    });
  };
  const addBom = async (event) => {
    event.preventDefault();
    if (!selected || !bom.material_name.trim() || Number(bom.planned_quantity) <= 0 || !bom.unit) return;
    const added = await run(async () => {
      const { error } = await supabase.rpc("add_job_bom_material", {
        target_job_id: selected,
        material: bom.material_name.trim(),
        material_quantity: Number(bom.planned_quantity),
        material_unit: bom.unit,
      });
      if (error) throw error;
    });
    if (added) setBom({ material_name: "", planned_quantity: "", unit: "" });
  };
  const selectedBom = bomItems.filter((item) => item.job_id === selected);
  const matchingJobs = useMemo(() => {
    const terms = jobSearch
      .toLowerCase()
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (!terms.length) return jobs;
    return jobs
      .map((item) => {
        const bomText = bomItems
          .filter((bomItem) => bomItem.job_id === item.id)
          .map((bomItem) => `${bomItem.material_name} ${bomItem.unit}`)
          .join(" ");
        const searchable = [
          item.job_name,
          item.customer_name,
          item.design_requirements,
          item.height,
          item.breadth,
          item.length,
          item.sheet_count,
          item.status,
          bomText,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        const score = terms.reduce(
          (total, term) => total + (searchable.includes(term) ? 1 : 0),
          0,
        );
        return { item, score };
      })
      .filter(({ score }) => score === terms.length)
      .sort((left, right) => right.score - left.score)
      .map(({ item }) => item);
  }, [jobs, bomItems, jobSearch]);
  return (
    <>
      <div className="module-heading">
        <div>
          <p>
            Create a job card with sheets from inventory and BOM purchase requests. Completing a job card deducts BOM items and adds 1 finished good.
          </p>
        </div>
        {canManageJobs && (
          <button
            className="primary-button compact"
            onClick={() => {
              const nextOpen = !open;
              setOpen(nextOpen);
              if (nextOpen) clearJobForm();
              setFormError("");
            }}
          >
            <Plus size={17} />
            Create job card
          </button>
        )}
      </div>
      {!canManageJobs && (
        <p className="access-note">
          Job cards are accessed only by the Manufacturing Admin and Manufacturing Manager.
        </p>
      )}
      {open && canManageJobs && (
        <form className="record-form panel" onSubmit={createJob}>
          <Field
            label="Job name"
            value={job.job_name}
            onChange={(e) => setJob({ ...job, job_name: e.target.value })}
          />
          <Field
            label="Customer"
            value={job.customer_name}
            onChange={(e) => setJob({ ...job, customer_name: e.target.value })}
          />
          <Field
            label="Design requirements"
            value={job.design_requirements}
            onChange={(e) =>
              setJob({ ...job, design_requirements: e.target.value })
            }
            placeholder="Design / drawing reference"
          />
          <label className="field">
            <span>Design requirement images</span>
            <input
              key={imageInputKey}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              onChange={(event) => {
                const newImages = Array.from(event.target.files || []);
                setDesignImages((current) => [...current, ...newImages]);
                setImageInputKey((current) => current + 1);
              }}
            />
            <small>
              Optional: select any number of PNG, JPG, or WebP images. Each image may be up to 5 MB. Existing images stay attached when editing.
            </small>
            {designImages.length > 0 && (
              <div className="image-selection-summary">
                <small>
                  {designImages.length} image{designImages.length === 1 ? "" : "s"} selected
                </small>
                <div className="selected-image-list">
                  {designImages.map((image, index) => (
                    <button
                      key={`${image.name}-${image.size}-${index}`}
                      type="button"
                      className="remove-image"
                      onClick={() =>
                        setDesignImages((current) =>
                          current.filter((_, imageIndex) => imageIndex !== index),
                        )
                      }
                    >
                      {image.name} ×
                    </button>
                  ))}
                </div>
              </div>
            )}
          </label>
          <Field
            label="Height"
            type="number"
            value={job.height}
            onChange={(e) => setJob({ ...job, height: e.target.value })}
          />
          <Field
            label="Breadth"
            type="number"
            value={job.breadth}
            onChange={(e) => setJob({ ...job, breadth: e.target.value })}
          />
          <Field
            label="Length"
            type="number"
            value={job.length}
            onChange={(e) => setJob({ ...job, length: e.target.value })}
          />
          <Field
            label={`No. of sheets (Available in inventory: ${availableSheets})`}
            type="number"
            value={job.sheet_count}
            onChange={(e) => setJob({ ...job, sheet_count: e.target.value })}
          />
          {formError && <p className="form-error">{formError}</p>}
          <button className="primary-button compact" disabled={saving}>
            {saving ? "Saving job card…" : editing ? "Save job card changes" : "Save job card"}
          </button>
        </form>
      )}
      <section className="panel table-panel">
        <div className="job-table-heading">
          <div>
            <h3>Job cards</h3>
            <p>Click a job card to plan its BOM materials, or search by customer, material, requirement, or dimension.</p>
          </div>
          <label className="job-search">
            <span>Search job cards</span>
            <input
              value={jobSearch}
              onChange={(event) => setJobSearch(event.target.value)}
              placeholder="e.g. Apollo steel cabinet"
            />
          </label>
        </div>
        {matchingJobs.length ? (
          <table>
            <thead>
              <tr>
                <th>Job</th>
                <th>Customer</th>
                <th>Requirements</th>
                <th>Design image</th>
                <th>Height</th>
                <th>Breadth</th>
                <th>Length</th>
                <th>No. of sheets</th>
                <th>Status</th>
                {canManageJobs && <th>Action</th>}
              </tr>
            </thead>
            <tbody>
              {matchingJobs.map((item) => (
                <tr
                  key={item.id}
                  className={selected === item.id ? "selected-row" : ""}
                  onClick={() => setSelected(item.id)}
                >
                  <td>{item.job_name}</td>
                  <td>{item.customer_name || "—"}</td>
                  <td>{item.design_requirements || "—"}</td>
                  <td>
                    {(() => {
                      const images = Array.isArray(item.design_image_urls)
                        ? item.design_image_urls
                        : item.design_image_url
                          ? [item.design_image_url]
                          : [];
                      return images.length ? (
                        <div className="design-image-list">
                          {images.map((url, index) => (
                            <a
                              key={url}
                              href={url}
                              target="_blank"
                              rel="noreferrer"
                              className="design-image-link"
                              title={`Open design image ${index + 1}`}
                            >
                              <img src={url} alt={`Design requirement ${index + 1}`} />
                            </a>
                          ))}
                        </div>
                      ) : (
                        "—"
                      );
                    })()}
                  </td>
                  <td>{item.height || "—"}</td>
                  <td>{item.breadth || "—"}</td>
                  <td>{item.length || "—"}</td>
                  <td>{item.sheet_count || "—"}</td>
                  <td>
                    <span className={`work-status ${item.status === "completed" ? "completed" : "pending"}`}>
                      {item.status}
                    </span>
                  </td>
                  {canManageJobs && (
                    <td className="action-cell">
                      <button
                        className="row-action"
                        onClick={(event) => {
                          event.stopPropagation();
                          editJob(item);
                        }}
                      >
                        Edit job
                      </button>
                      {item.status !== "completed" && (
                        <button
                          className="row-action row-complete"
                          onClick={(event) => {
                            event.stopPropagation();
                            completeJob(item);
                          }}
                        >
                          Completed job
                        </button>
                      )}
                      <button
                        className="row-action row-delete"
                        onClick={(event) => {
                          event.stopPropagation();
                          deleteJob(item);
                        }}
                      >
                        Delete job
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">
            <FileBarChart size={27} />
            {jobs.length ? "No job cards match this search." : "No job cards created."}
          </div>
        )}
      </section>
      {selected && canManageJobs && (
        <>
          <form className="record-form panel" onSubmit={addBom}>
            <label className="field">
              <span>BOM material</span>
              <input
                required
                list="raw-material-suggestions"
                value={bom.material_name}
                onChange={(e) =>
                  setBom({ ...bom, material_name: e.target.value })
                }
                placeholder="Type a material name"
              />
              <datalist id="raw-material-suggestions">
                {materials.map((material) => (
                  <option key={material.id} value={material.name} />
                ))}
              </datalist>
            </label>
            <Field
              label="Planned quantity"
              type="number"
              value={bom.planned_quantity}
              onChange={(e) =>
                setBom({ ...bom, planned_quantity: e.target.value })
              }
            />
            <Field
              label="Unit"
              type="unit"
              value={bom.unit}
              onChange={(e) => setBom({ ...bom, unit: e.target.value })}
            />
            <button className="primary-button compact">Add BOM item</button>
          </form>
          <section className="panel table-panel">
            <h3>Selected job card BOM</h3>
            {selectedBom.length ? (
              <table>
                <thead>
                  <tr>
                    <th>Material</th>
                    <th>Planned quantity</th>
                    <th>Unit</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedBom.map((item) => (
                    <tr key={item.id}>
                      <td>{item.material_name}</td>
                      <td>{item.planned_quantity}</td>
                      <td>{item.unit}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="empty">No BOM items planned for this job card.</div>
            )}
          </section>
        </>
      )}
    </>
  );
}
function PurchaseOrders({
  rows,
  purchaseRequests,
  materials,
  role,
  department,
  onCreateRequest,
  onAcceptRequest,
  onSave,
  onDelete,
  onReceive,
}) {
  const [requestOpen, setRequestOpen] = useState(false);
  const [poOpen, setPoOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [activeRequest, setActiveRequest] = useState(null);
  const [formError, setFormError] = useState("");
  const [deliveryDates, setDeliveryDates] = useState({});

  const isSuperAdmin = role === "superadmin";
  const canRequest =
    isSuperAdmin ||
    (department === "Manufacturing" && ["manager", "admin"].includes(role));
  const canAcceptCreatePo =
    isSuperAdmin ||
    (department === "Marketing" && ["manager", "admin"].includes(role));
  const canReceive =
    isSuperAdmin ||
    (department === "Manufacturing" && ["manager", "admin"].includes(role));

  const [requestForm, setRequestForm] = useState({
    material: "Sheets",
    material_quantity: "",
    material_unit: "Sheets",
    notes: "",
  });

  const blankPo = {
    supplier: "",
    material: "",
    material_code: "",
    material_quantity: "",
    material_unit: "",
    material_unit_cost: "",
  };
  const [poForm, setPoForm] = useState(blankPo);

  const semanticMaterialOptions = useMemo(() => {
    const map = new Map();
    map.set("sheets", {
      id: "default-sheets",
      label: "Sheets",
      sublabel: "Default constant material (updates inventory on receipt)",
      keywords: "sheet plate panel default",
      unit: "Sheets",
      existing: materials.some(
        (m) => m.name?.trim().toLowerCase() === "sheets",
      ),
    });
    materials.forEach((m) => {
      const key = m.name.trim().toLowerCase();
      map.set(key, {
        id: m.id,
        label: m.name,
        sublabel: `Already in inventory: ${m.stock} ${m.unit} — quantity will be updated`,
        keywords: `${m.name} ${m.unit} existing`,
        unit: m.unit,
        existing: true,
      });
    });
    rows.forEach((r) => {
      if (!r.material_name) return;
      const key = r.material_name.trim().toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          id: `po-${key}`,
          label: r.material_name,
          sublabel: `Previously ordered (${r.unit}) — quantity will be updated`,
          keywords: `${r.material_name} ${r.unit} previous`,
          unit: r.unit,
          existing: true,
        });
      }
    });
    return Array.from(map.values());
  }, [materials, rows]);

  const submitRequest = async (event) => {
    event.preventDefault();
    if (!requestForm.material.trim()) {
      setFormError("Select or enter a material name.");
      return;
    }
    if (Number(requestForm.material_quantity) <= 0) {
      setFormError("Quantity must be greater than zero.");
      return;
    }
    if (!requestForm.material_unit) {
      setFormError("Select a unit.");
      return;
    }
    setFormError("");
    const saved = await onCreateRequest(requestForm);
    if (saved) {
      setRequestOpen(false);
      setRequestForm({
        material: "Sheets",
        material_quantity: "",
        material_unit: "Sheets",
        notes: "",
      });
    }
  };

  const submitPo = async (event) => {
    event.preventDefault();
    if (!poForm.supplier.trim()) {
      setFormError("Enter the vendor name.");
      return;
    }
    if (Number(poForm.material_quantity) <= 0) {
      setFormError("Quantity must be greater than zero.");
      return;
    }
    if (
      Number(poForm.material_unit_cost) < 0 ||
      poForm.material_unit_cost === ""
    ) {
      setFormError("Enter the unit cost.");
      return;
    }
    setFormError("");
    const saved = activeRequest
      ? await onAcceptRequest(activeRequest.id, poForm)
      : await onSave(
          {
            ...poForm,
            material_code: "",
            material_quantity: Number(poForm.material_quantity),
            material_unit_cost: Number(poForm.material_unit_cost),
          },
          editing?.id,
        );
    if (saved) {
      setPoOpen(false);
      setEditing(null);
      setActiveRequest(null);
      setPoForm(blankPo);
    }
  };

  const editPo = (row) => {
    setEditing(row);
    setActiveRequest(null);
    setPoForm({
      supplier: row.supplier_name || "",
      material: row.material_name || "",
      material_code: "",
      material_quantity: row.quantity || "",
      material_unit: row.unit || "",
      material_unit_cost: row.unit_cost || "",
    });
    setFormError("");
    setPoOpen(true);
  };

  const acceptRequest = (request) => {
    setEditing(null);
    setActiveRequest(request);
    setPoForm({
      supplier: "",
      material: request.material_name || "",
      material_code: "",
      material_quantity: request.planned_quantity || "",
      material_unit: request.unit || "",
      material_unit_cost: "",
    });
    setFormError("");
    setPoOpen(true);
  };

  const remove = async (row) => {
    if (
      !window.confirm(
        `Delete purchase order for ${row.material_name}? Its received stock will be reversed if it has not been issued.`,
      )
    )
      return;
    const deleted = await onDelete(row.id);
    if (deleted && editing?.id === row.id) {
      setPoOpen(false);
      setEditing(null);
      setPoForm(blankPo);
    }
  };

  const selectedIsExisting = materials.some(
    (m) => m.name?.trim().toLowerCase() === requestForm.material.trim().toLowerCase(),
  );

  return (
    <>
      <div className="module-heading">
        <div>
          <p>
            Manufacturing Manager/Admin creates purchase requests (Sheets defaulted without quantity). Marketing Manager/Admin accepts and creates the PO. Manufacturing Manager/Admin enters the received date to add stock to inventory.
          </p>
        </div>
        {canRequest && (
          <button
            className="primary-button compact"
            onClick={() => {
              setRequestOpen(!requestOpen);
              setPoOpen(false);
              setFormError("");
            }}
          >
            <Plus size={17} />
            Create purchase order request
          </button>
        )}
      </div>

      {requestOpen && canRequest && (
        <form className="record-form panel" onSubmit={submitRequest}>
          <SemanticSearchSelect
            label={`Material (${selectedIsExisting ? "Existing — updates quantity" : "New — adds to inventory"})`}
            placeholder="Search previously purchased items or type new..."
            items={semanticMaterialOptions}
            textValue={requestForm.material}
            allowCustom
            onTextChange={(next) =>
              setRequestForm({ ...requestForm, material: next })
            }
            onSelect={(item) => {
              if (!item) return;
              setRequestForm({
                ...requestForm,
                material: item.label,
                material_unit: item.unit || requestForm.material_unit || "Sheets",
              });
            }}
          />
          <Field
            label="Quantity"
            type="number"
            placeholder="Enter quantity"
            value={requestForm.material_quantity}
            onChange={(e) =>
              setRequestForm({ ...requestForm, material_quantity: e.target.value })
            }
          />
          <Field
            label="Unit"
            type="unit"
            value={requestForm.material_unit}
            onChange={(e) =>
              setRequestForm({ ...requestForm, material_unit: e.target.value })
            }
          />
          <Field
            label="Notes (optional)"
            required={false}
            value={requestForm.notes}
            onChange={(e) =>
              setRequestForm({ ...requestForm, notes: e.target.value })
            }
          />
          {formError && <p className="form-error">{formError}</p>}
          <button className="primary-button compact">
            Send to Marketing for PO
          </button>
        </form>
      )}

      {poOpen && canAcceptCreatePo && (
        <form className="record-form panel" onSubmit={submitPo}>
          <Field
            label="Vendor name"
            value={poForm.supplier}
            onChange={(e) => setPoForm({ ...poForm, supplier: e.target.value })}
          />
          <Field
            label="Raw material name"
            value={poForm.material}
            readOnly={Boolean(activeRequest)}
            onChange={(e) => setPoForm({ ...poForm, material: e.target.value })}
          />
          <Field
            label="Quantity"
            type="number"
            value={poForm.material_quantity}
            onChange={(e) =>
              setPoForm({ ...poForm, material_quantity: e.target.value })
            }
          />
          <Field
            label="Unit"
            type="unit"
            value={poForm.material_unit}
            onChange={(e) =>
              setPoForm({ ...poForm, material_unit: e.target.value })
            }
          />
          <Field
            label="Unit cost"
            type="number"
            value={poForm.material_unit_cost}
            onChange={(e) =>
              setPoForm({ ...poForm, material_unit_cost: e.target.value })
            }
          />
          {formError && <p className="form-error">{formError}</p>}
          <button className="primary-button compact">
            {editing ? "Save PO changes" : "Accept & create PO"}
          </button>
        </form>
      )}

      {purchaseRequests.length > 0 && (
        <section className="panel table-panel purchase-request-panel">
          <h3>Purchase requests (Manufacturing & Job Card BOM)</h3>
          <p className="table-intro">
            Marketing Manager/Admin accepts pending requests to create a PO. Once Manufacturing confirms receipt, the request status becomes Purchased.
          </p>
          <table>
            <thead>
              <tr>
                <th>Source</th>
                <th>Material</th>
                <th>Quantity</th>
                <th>Unit</th>
                <th>Status</th>
                {canAcceptCreatePo && <th>Action</th>}
              </tr>
            </thead>
            <tbody>
              {purchaseRequests.map((request) => (
                <tr key={request.id}>
                  <td>{request.jobs?.job_name ? `Job Card: ${request.jobs.job_name}` : "Manufacturing PO Request"}</td>
                  <td>{request.material_name}</td>
                  <td>{request.planned_quantity}</td>
                  <td>{request.unit}</td>
                  <td>
                    <span className={`work-status ${request.status === "purchased" ? "completed" : "pending"}`}>
                      {request.status}
                    </span>
                  </td>
                  {canAcceptCreatePo && (
                    <td>
                      {request.status === "pending" ? (
                        <button
                          className="row-action"
                          onClick={() => acceptRequest(request)}
                        >
                          Accept & create PO
                        </button>
                      ) : (
                        "—"
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="panel table-panel">
        <h3>Created purchase orders</h3>
        {rows.length ? (
          <table>
            <thead>
              <tr>
                <th>Vendor</th>
                <th>Material</th>
                <th>Quantity</th>
                <th>Unit</th>
                <th>Delivery & inventory receipt</th>
                <th>Total</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>{row.supplier_name}</td>
                  <td>{row.material_name}</td>
                  <td>{row.quantity}</td>
                  <td>{row.unit}</td>
                  <td>
                    {row.status === "received" ? (
                      <>Received {row.received_at ? new Date(row.received_at).toLocaleDateString("en-IN") : ""}</>
                    ) : canReceive ? (
                      <span className="delivery-action">
                        <input
                          type="date"
                          value={deliveryDates[row.id] || ""}
                          onChange={(event) =>
                            setDeliveryDates({ ...deliveryDates, [row.id]: event.target.value })
                          }
                        />
                        <button
                          className="row-action"
                          onClick={() => {
                            const date = deliveryDates[row.id];
                            if (!date) {
                              setFormError("Choose the received date before adding to inventory.");
                              return;
                            }
                            onReceive(row.id, date);
                          }}
                        >
                          Receive to inventory
                        </button>
                      </span>
                    ) : (
                      "Awaiting Manufacturing receipt"
                    )}
                  </td>
                  <td>{money.format(row.total_amount || 0)}</td>
                  <td>
                    {canAcceptCreatePo && row.status !== "received" && (
                      <button className="row-action" onClick={() => editPo(row)}>
                        Edit PO
                      </button>
                    )}
                    <button
                      className="row-action row-delete"
                      onClick={() => remove(row)}
                    >
                      Delete PO
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">
            <ClipboardList size={27} />
            No purchase orders created yet.
          </div>
        )}
      </section>
    </>
  );
}
function WorkInProgressModule({ rows }) {
  const activeRows = rows.filter((item) => Number(item.quantity) > 0);
  return (
    <section className="panel table-panel">
      <div className="inventory-section-heading">
        <div>
          <h3>Work in progress</h3>
          <p>Completed intermediate processes are stored here and can be procured by the next process without approval.</p>
        </div>
      </div>
      {activeRows.length ? (
        <table>
          <thead>
            <tr>
              <th>Item / Product</th>
              <th>Completed process</th>
              <th>Completed by</th>
              <th>Available quantity</th>
              <th>Completed at</th>
            </tr>
          </thead>
          <tbody>
            {activeRows.map((item) => (
              <tr key={item.id}>
                <td>{item.item_name || item.products?.name || "—"}</td>
                <td>{item.process_definitions?.name || "—"}</td>
                <td>{item.employees?.full_name || "—"}</td>
                <td>{item.quantity}</td>
                <td>{new Date(item.completed_at).toLocaleString("en-IN")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="empty">
          <Workflow size={27} />
          No work in progress available.
        </div>
      )}
    </section>
  );
}
function MaterialProcurement({
  role,
  department,
  materials,
  workInProgress,
  requests,
  onProcure,
  onApprove,
  onRelease,
  onDelete,
}) {
  const [open, setOpen] = useState(false);
  const [selectedItem, setSelectedItem] = useState(null);
  const [quantity, setQuantity] = useState("");
  const [error, setError] = useState("");
  const canApprove =
    role === "superadmin" ||
    (department === "Manufacturing" && ["manager", "admin"].includes(role));

  const procurementItems = useMemo(() => {
    const rawOptions = materials
      .filter((m) => Number(m.stock) > 0)
      .map((m) => ({
        id: m.id,
        type: "raw_material",
        stock: Number(m.stock),
        unit: m.unit,
        label: m.name,
        sublabel: `Raw Material · Available: ${m.stock} ${m.unit} (Requires Manufacturing Manager/Admin approval)`,
        keywords: `raw material ${m.name} ${m.unit}`,
      }));
    const wipOptions = workInProgress
      .filter((w) => Number(w.quantity) > 0)
      .map((w) => {
        const displayName = w.item_name || w.products?.name || "WIP Item";
        const procName = w.process_definitions?.name || "Previous process";
        return {
          id: w.id,
          type: "wip",
          stock: Number(w.quantity),
          unit: "Units",
          label: `${displayName} — from ${procName}`,
          sublabel: `Work in Progress · Available: ${w.quantity} (No approval required)`,
          keywords: `wip work in progress ${displayName} ${procName} ${w.products?.name || ""}`,
        };
      });
    return [...wipOptions, ...rawOptions];
  }, [materials, workInProgress]);

  const submit = async (event) => {
    event.preventDefault();
    if (!selectedItem || !Number.isFinite(Number(quantity)) || Number(quantity) <= 0) {
      setError("Search and select an item, then enter a quantity greater than zero.");
      return;
    }
    if (Number(quantity) > selectedItem.stock) {
      setError(`Requested quantity exceeds available stock (${selectedItem.stock}).`);
      return;
    }
    const result = await onProcure({
      target_type: selectedItem.type,
      target_id: selectedItem.id,
      quantity: Number(quantity),
    });
    if (result) {
      setSelectedItem(null);
      setQuantity("");
      setError("");
      setOpen(false);
    }
  };
  return (
    <>
      <div className="module-heading">
        <div>
          <h2>Material procurement</h2>
          <p>
            Search Raw Materials or Work in Progress. Raw materials require Manufacturing Manager/Admin approval; Work in Progress is procured immediately without approval.
          </p>
        </div>
        <button
          className="primary-button compact"
          onClick={() => setOpen(!open)}
        >
          <Plus size={17} />
          Procure material
        </button>
      </div>
      {open && (
        <form className="record-form panel" noValidate onSubmit={submit}>
          <SemanticSearchSelect
            label="Raw material or Work in Progress"
            placeholder="Semantic search material or WIP process output..."
            items={procurementItems}
            selectedId={selectedItem?.id || ""}
            onSelect={(item) => {
              setSelectedItem(item);
              setError("");
            }}
          />
          <Field
            label={`Quantity${selectedItem ? ` (max ${selectedItem.stock})` : ""}`}
            type="number"
            value={quantity}
            onChange={(event) => {
              setQuantity(event.target.value);
              setError("");
            }}
          />
          {error && <p className="form-error">{error}</p>}
          <button className="primary-button compact">
            {selectedItem?.type === "wip" ? "Procure WIP immediately" : "Submit raw material request"}
          </button>
        </form>
      )}
      <section className="panel table-panel">
        {requests.length ? (
          <table>
            <thead>
              <tr>
                <th>Item</th>
                <th>Source</th>
                <th>Quantity</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {requests.map((request) => (
                <tr key={request.id}>
                  <td>{request.item_name || request.raw_materials?.name || "—"}</td>
                  <td>{request.item_type === "wip" ? "Work in progress" : "Raw material"}</td>
                  <td>
                    {request.quantity} {request.raw_materials?.unit || ""}
                  </td>
                  <td>
                    <b className={`status status-${request.status}`}>
                      {request.status}
                    </b>
                  </td>
                  <td>
                    {request.status === "requested" && (
                      <>
                        <button
                          className="row-action"
                          onClick={() => onDelete(request.id)}
                        >
                          Delete
                        </button>
                        {canApprove && (
                          <button
                            className="row-action"
                            onClick={() => onApprove(request.id)}
                          >
                            Approve
                          </button>
                        )}
                      </>
                    )}
                    {request.status === "approved" && (
                      <button
                        className="row-action"
                        onClick={() => onRelease(request.id)}
                      >
                        Release material
                      </button>
                    )}
                    {request.status === "released" && "Procured"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">
            <Warehouse size={27} />
            No material procurement requests yet.
          </div>
        )}
      </section>
    </>
  );
}
function DispatchModule({ products, rows, onDispatch }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [form, setForm] = useState({
    product_id: "",
    customer_name: "",
    dispatch_number: "",
    quantity: "",
    cost: "",
  });
  const selected = products.find((product) => product.id === form.product_id);
  const submit = async (event) => {
    event.preventDefault();
    if (!selected) {
      setError("Select a finished product.");
      return;
    }
    if (!form.customer_name.trim()) {
      setError("Enter the customer name.");
      return;
    }
    if (!Number.isFinite(Number(form.quantity)) || Number(form.quantity) <= 0) {
      setError("Dispatch quantity must be greater than zero.");
      return;
    }
    if (Number(form.quantity) > Number(selected.stock)) {
      setError(`Only ${selected.stock} units are available for dispatch.`);
      return;
    }
    if (form.cost === "" || !Number.isFinite(Number(form.cost)) || Number(form.cost) < 0) {
      setError("Enter a valid price.");
      return;
    }
    const saved = await onDispatch(form);
    if (saved) {
      setOpen(false);
      setError("");
      setForm({
        product_id: "",
        customer_name: "",
        dispatch_number: "",
        quantity: "",
        cost: "",
      });
    }
  };
  return (
    <>
      <div className="module-heading">
        <div>
          <h2>Dispatch</h2>
          <p>
            Maintained by Manufacturing Manager and Admin. Dispatch from finished goods inventory with price tracking.
          </p>
        </div>
        <button
          className="primary-button compact"
          onClick={() => setOpen(!open)}
        >
          <Plus size={17} />
          Create dispatch
        </button>
      </div>
      {open && (
        <form className="record-form panel" noValidate onSubmit={submit}>
          <label className="field">
            <span>Finished product</span>
            <select
              value={form.product_id}
              onChange={(event) => {
                setForm({ ...form, product_id: event.target.value });
                setError("");
              }}
            >
              <option value="">Select product</option>
              {products.map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name} — available: {product.stock}
                </option>
              ))}
            </select>
          </label>
          <Field
            label="Customer"
            value={form.customer_name}
            onChange={(event) => {
              setForm({ ...form, customer_name: event.target.value });
              setError("");
            }}
          />
          <Field
            label="Vehicle number"
            value={form.dispatch_number}
            onChange={(event) =>
              setForm({ ...form, dispatch_number: event.target.value })
            }
          />
          <Field
            label={`Quantity${selected ? ` (max ${selected.stock})` : ""}`}
            type="number"
            value={form.quantity}
            onChange={(event) => {
              setForm({ ...form, quantity: event.target.value });
              setError("");
            }}
          />
          <Field
            label="Price"
            type="number"
            value={form.cost}
            onChange={(event) => {
              setForm({ ...form, cost: event.target.value });
              setError("");
            }}
          />
          {error && <p className="form-error">{error}</p>}
          <button className="primary-button compact">Confirm dispatch</button>
        </form>
      )}
      <section className="panel table-panel">
        {rows.length ? (
          <table>
            <thead>
              <tr>
                <th>Date & time</th>
                <th>Finished product</th>
                <th>Customer</th>
                <th>Vehicle no.</th>
                <th>Quantity</th>
                <th>Price</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>{new Date(row.created_at).toLocaleString("en-IN")}</td>
                  <td>{row.products?.name}</td>
                  <td>{row.customer_name}</td>
                  <td>{row.dispatch_number || "—"}</td>
                  <td>{row.quantity}</td>
                  <td>{money.format(row.cost || 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">
            <PackageCheck size={27} />
            No dispatches recorded.
          </div>
        )}
      </section>
    </>
  );
}
function ProductionModule({
  products,
  processes,
  employees,
  assignments,
  role,
  department,
  assignedProcess,
  employee,
  onStartAssignment,
  onCompleteAssignment,
  onAssignProcess,
}) {
  const [assignmentOpen, setAssignmentOpen] = useState(false);
  const [assignmentProductId, setAssignmentProductId] = useState("");
  const [completionInputs, setCompletionInputs] = useState({});
  const [actionError, setActionError] = useState("");
  const isSuperAdmin = role === "superadmin";
  const canAssignProcesses =
    isSuperAdmin ||
    (department === "Manufacturing" && ["admin", "manager"].includes(role));
  const assignableProducts = isSuperAdmin
    ? products
    : products.filter((product) => product.assigned_manager_id === employee?.id);
  const manufacturingEmployees = useMemo(
    () =>
      employees
        .filter(
          (person) =>
            person.department === "Manufacturing" &&
            person.role === "employee" &&
            person.login_status === "active",
        )
        .map((person) => ({
          id: person.id,
          label: person.full_name,
          sublabel: `${person.department} · ${person.email}`,
          keywords: `${person.full_name} ${person.email} ${person.department} ${person.role}`,
        })),
    [employees],
  );
  const selectedProcesses = processes.filter(
    (process) => process.product_id === assignmentProductId,
  );
  const assignmentFor = (processId) =>
    assignments.find((assignment) => assignment.process_id === processId);
  const visibleAssignments = canAssignProcesses
    ? isSuperAdmin
      ? assignments
      : assignments.filter((assignment) => {
          const prod = products.find((p) => p.id === assignment.product_id);
          return (
            prod?.assigned_manager_id === employee?.id ||
            assignment.employee_id === employee?.id
          );
        })
    : assignments.filter((assignment) => assignment.employee_id === employee?.id);

  const getCompletion = (id) =>
    completionInputs[id] || { quantity: "", customName: "" };
  const setCompletion = (id, patch) =>
    setCompletionInputs((current) => ({
      ...current,
      [id]: { ...getCompletion(id), ...patch },
    }));

  return (
    <>
      <div className="module-heading">
        <div>
          <p>
            {assignedProcess
              ? `My assigned process: ${assignedProcess.name}${assignedProcess.products?.name ? ` — ${assignedProcess.products.name}` : ""}. Procure materials, start work, then enter quantity & optional rename to complete.`
              : "Manufacturing Manager/Admin assigns processes for their assigned products to Manufacturing employees."}
          </p>
        </div>
        {canAssignProcesses && (
          <button
            className="primary-button compact"
            onClick={() => setAssignmentOpen(!assignmentOpen)}
          >
            <Users size={17} />
            Assign process
          </button>
        )}
      </div>
      {assignmentOpen && canAssignProcesses && (
        <section className="panel process-assignment-panel">
          <h3>Assign Manufacturing employees to product processes</h3>
          <p>
            {assignableProducts.length
              ? "Choose one of your assigned products, then use semantic search to assign a Manufacturing employee to each process."
              : "No products have been assigned to you by Super Admin in Process Builder yet."}
          </p>
          {assignableProducts.length > 0 && (
            <label className="field assignment-product">
              <span>Product</span>
              <select
                value={assignmentProductId}
                onChange={(event) => setAssignmentProductId(event.target.value)}
              >
                <option value="">Select product</option>
                {assignableProducts.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {assignmentProductId && (
            selectedProcesses.length ? (
              <div className="process-assignment-list">
                {selectedProcesses.map((process, index) => {
                  const assignment = assignmentFor(process.id);
                  return (
                    <div className="process-assign-item" key={process.id}>
                      <SemanticSearchSelect
                        label={`Process ${index + 1}: ${process.name}`}
                        placeholder="Semantic search Manufacturing employee..."
                        items={manufacturingEmployees}
                        selectedId={assignment?.employee_id || ""}
                        onSelect={(selectedEmp) => {
                          onAssignProcess(selectedEmp ? selectedEmp.id : null, process.id);
                        }}
                        emptyText="No active Manufacturing employees found."
                      />
                      {assignment?.employee_id && (
                        <button
                          type="button"
                          className="row-action row-delete clear-assign-btn"
                          onClick={() => onAssignProcess(null, process.id)}
                        >
                          Unassign
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="access-note">No processes have been created for this product yet.</p>
            )
          )}
        </section>
      )}
      {actionError && <p className="app-error">{actionError}</p>}
      <section className="panel table-panel">
        <h3>Process work assignments</h3>
        {visibleAssignments.length ? (
          <table>
            <thead>
              <tr>
                <th>Product name</th>
                <th>Process</th>
                {canAssignProcesses && <th>Assigned employee</th>}
                <th>Status</th>
                <th>Output</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {visibleAssignments.map((assignment) => {
                const comp = getCompletion(assignment.id);
                const isMine = assignment.employee_id === employee?.id;
                return (
                  <tr key={assignment.id}>
                    <td>{assignment.products?.name || "—"}</td>
                    <td>{assignment.process_definitions?.name || "—"}</td>
                    {canAssignProcesses && <td>{assignment.employees?.full_name || "—"}</td>}
                    <td>
                      <span className={`work-status ${assignment.status}`}>
                        {assignment.status === "completed"
                          ? "Completed"
                          : assignment.status === "in_progress"
                            ? "In progress"
                            : "Pending"}
                      </span>
                    </td>
                    <td>
                      {assignment.status === "completed"
                        ? `${assignment.completed_quantity || 1}${assignment.output_name ? ` (${assignment.output_name})` : ""}`
                        : "—"}
                    </td>
                    <td>
                      {isMine && assignment.status === "pending" && (
                        <button
                          className="row-action"
                          onClick={() => {
                            setActionError("");
                            onStartAssignment(assignment.id);
                          }}
                        >
                          Start working
                        </button>
                      )}
                      {isMine && assignment.status === "in_progress" && (
                        <div className="process-complete-controls">
                          <input
                            type="number"
                            step="any"
                            min="0.01"
                            placeholder="Qty"
                            value={comp.quantity}
                            onChange={(event) =>
                              setCompletion(assignment.id, { quantity: event.target.value })
                            }
                          />
                          <input
                            type="text"
                            placeholder="Rename output (optional)"
                            value={comp.customName}
                            onChange={(event) =>
                              setCompletion(assignment.id, { customName: event.target.value })
                            }
                          />
                          <button
                            className="row-action row-complete"
                            onClick={() => {
                              if (!Number.isFinite(Number(comp.quantity)) || Number(comp.quantity) <= 0) {
                                setActionError("Enter the created quantity greater than zero before completing.");
                                return;
                              }
                              setActionError("");
                              onCompleteAssignment(
                                assignment.id,
                                Number(comp.quantity),
                                comp.customName.trim(),
                              );
                            }}
                          >
                            Mark completed
                          </button>
                        </div>
                      )}
                      {(!isMine || assignment.status === "completed") && "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <div className="empty">
            <Workflow size={27} />
            No process work has been assigned yet.
          </div>
        )}
      </section>
    </>
  );
}
function SalesHistory({ rows }) {
  const [period, setPeriod] = useState("all");
  const [customer, setCustomer] = useState("all");
  const now = Date.now();
  const windowMs =
    period === "daily"
      ? 86400000
      : period === "weekly"
        ? 604800000
        : period === "monthly"
          ? 2592000000
          : null;
  const customers = [...new Set(rows.map((row) => row.customer_name))];
  const visible = rows.filter(
    (row) =>
      (customer === "all" || row.customer_name === customer) &&
      (windowMs === null || now - new Date(row.created_at).getTime() <= windowMs),
  );
  return (
    <>
      <div className="module-heading">
        <div>
          <h2>Sales & customers</h2>
          <p>
            History of dispatches accessible to Marketing, HR, and Manufacturing Manager.
          </p>
        </div>
      </div>
      <div className="history-controls panel">
        <div className="period-tabs">
          {["all", "daily", "weekly", "monthly"].map((item) => (
            <button
              key={item}
              className={period === item ? "selected" : ""}
              onClick={() => setPeriod(item)}
            >
              {item}
            </button>
          ))}
        </div>
        <select
          value={customer}
          onChange={(event) => setCustomer(event.target.value)}
        >
          <option value="all">All customers</option>
          {customers.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
        <strong>
          {money.format(
            visible.reduce((sum, item) => sum + Number(item.cost || 0), 0),
          )}
        </strong>
      </div>
      <section className="panel table-panel">
        {visible.length ? (
          <table>
            <thead>
              <tr>
                <th>Date & time</th>
                <th>Customer</th>
                <th>Product</th>
                <th>Vehicle no.</th>
                <th>Quantity</th>
                <th>Price</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => (
                <tr key={row.id}>
                  <td>{new Date(row.created_at).toLocaleString("en-IN")}</td>
                  <td>{row.customer_name}</td>
                  <td>{row.products?.name}</td>
                  <td>{row.dispatch_number || "—"}</td>
                  <td>{row.quantity}</td>
                  <td>{money.format(row.cost || 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">
            <BriefcaseBusiness size={27} />
            No dispatch history for this selection.
          </div>
        )}
      </section>
    </>
  );
}
function ExpenseModule({ rows, onAdd }) {
  const [open, setOpen] = useState(false);
  const [period, setPeriod] = useState("monthly");
  const [form, setForm] = useState({
    category: "",
    description: "",
    amount: "",
    recorded_at: new Date().toISOString().slice(0, 16),
  });
  const now = Date.now();
  const windowMs =
    period === "daily"
      ? 86400000
      : period === "weekly"
        ? 604800000
        : 2592000000;
  const visible = rows.filter(
    (row) =>
      now - new Date(row.recorded_at || row.created_at).getTime() <= windowMs,
  );
  const submit = async (event) => {
    event.preventDefault();
    const saved = await onAdd(form);
    if (saved) {
      setOpen(false);
      setForm({
        category: "",
        description: "",
        amount: "",
        recorded_at: new Date().toISOString().slice(0, 16),
      });
    }
  };
  return (
    <>
      <div className="module-heading">
        <div>
          <h2>Expenses</h2>
          <p>Track categorized costs with an exact date and time.</p>
        </div>
        <button
          className="primary-button compact"
          onClick={() => setOpen(!open)}
        >
          <Plus size={17} />
          Add expense
        </button>
      </div>
      <div className="history-controls panel">
        <div className="period-tabs">
          {["daily", "weekly", "monthly"].map((item) => (
            <button
              key={item}
              className={period === item ? "selected" : ""}
              onClick={() => setPeriod(item)}
            >
              {item}
            </button>
          ))}
        </div>
        <strong>
          {money.format(
            visible.reduce((sum, item) => sum + Number(item.amount), 0),
          )}
        </strong>
      </div>
      {open && (
        <form className="record-form panel" onSubmit={submit}>
          <Field
            label="Expense category"
            value={form.category}
            onChange={(event) =>
              setForm({ ...form, category: event.target.value })
            }
            placeholder="e.g. Electricity"
          />
          <Field
            label="Description"
            value={form.description}
            onChange={(event) =>
              setForm({ ...form, description: event.target.value })
            }
          />
          <Field
            label="Amount"
            type="number"
            value={form.amount}
            onChange={(event) =>
              setForm({ ...form, amount: event.target.value })
            }
          />
          <Field
            label="Date & time"
            type="datetime-local"
            value={form.recorded_at}
            onChange={(event) =>
              setForm({ ...form, recorded_at: event.target.value })
            }
          />
          <button className="primary-button compact">Save expense</button>
        </form>
      )}
      <section className="panel table-panel">
        {visible.length ? (
          <table>
            <thead>
              <tr>
                <th>Date & time</th>
                <th>Category</th>
                <th>Description</th>
                <th>Amount</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => (
                <tr key={row.id}>
                  <td>
                    {new Date(row.recorded_at || row.created_at).toLocaleString(
                      "en-IN",
                    )}
                  </td>
                  <td>{row.category}</td>
                  <td>{row.description || "—"}</td>
                  <td>{money.format(row.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">
            <ReceiptIndianRupee size={27} />
            No expense entries for this period.
          </div>
        )}
      </section>
    </>
  );
}
function PeopleModule({ rows, role, department, onCreateLogin }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [errors, setErrors] = useState({});
  const canManagePeople =
    role === "superadmin" ||
    (department === "HR" && ["manager", "admin"].includes(role));
  const [form, setForm] = useState({
    full_name: "",
    email: "",
    password: "",
    department: "",
    role: "employee",
    assigned_process_id: "",
  });
  const change = (key, value) => {
    setForm({ ...form, [key]: value });
    setErrors({ ...errors, [key]: "" });
  };
  const resetForm = () => {
    setEditing(null);
    setErrors({});
    setForm({
      full_name: "",
      email: "",
      password: "",
      department: "",
      role: "employee",
      assigned_process_id: "",
    });
  };
  const submit = async (event) => {
    event.preventDefault();
    if (!canManagePeople) return;
    const needsPassword = !editing || editing.login_status !== "active";
    const nextErrors = {};
    if (!form.full_name.trim())
      nextErrors.full_name = "Enter the employee's full name.";
    if (!/^\S+@\S+\.\S+$/.test(form.email.trim()))
      nextErrors.email = "Enter a valid work email address.";
    if (needsPassword && form.password.length < 8)
      nextErrors.password = "Password must contain at least 8 characters.";
    if (!needsPassword && form.password && form.password.length < 8)
      nextErrors.password = "Password must contain at least 8 characters.";
    if (form.role !== "superadmin" && !form.department)
      nextErrors.department = "Select a department (HR, Manufacturing, or Marketing).";
    if (Object.keys(nextErrors).length) {
      setErrors(nextErrors);
      return;
    }
    const saved = await onCreateLogin({
      ...form,
      action: editing ? "update" : "create",
      employee_id: editing?.id,
      email: form.email.trim().toLowerCase(),
      assigned_process_id: null,
    });
    if (saved) {
      setOpen(false);
      resetForm();
    }
  };
  const editEmployee = (row) => {
    setEditing(row);
    setForm({
      full_name: row.full_name || "",
      email: row.email || "",
      password: "",
      department: row.department || "",
      role: row.role || "employee",
      assigned_process_id: row.assigned_process_id || "",
    });
    setErrors({});
    setOpen(true);
  };
  const deleteEmployee = async (row) => {
    if (!window.confirm(`Delete ${row.full_name}'s account? They will no longer be able to sign in.`)) return;
    const deleted = await onCreateLogin({ action: "delete", employee_id: row.id });
    if (deleted && editing?.id === row.id) {
      setOpen(false);
      resetForm();
    }
  };
  return (
    <>
      <div className="module-heading">
        <div>
          <p>
            Create Employee, Manager, Admin, or Superadmin logins for HR, Manufacturing, and Marketing. Created users can sign in directly on the Sign In page.
          </p>
        </div>
        {canManagePeople && (
          <button
            className="primary-button compact"
            onClick={() => {
              const nextOpen = !open;
              setOpen(nextOpen);
              if (nextOpen) resetForm();
            }}
          >
            <Plus size={17} />
            Create employee login
          </button>
        )}
      </div>
      {open && canManagePeople && (
        <form className="record-form panel" noValidate onSubmit={submit}>
          <label className={`field ${errors.full_name ? "field-invalid" : ""}`}>
            <span>Full name</span>
            <input
              value={form.full_name}
              onChange={(event) => change("full_name", event.target.value)}
            />
            {errors.full_name && (
              <small className="field-error">{errors.full_name}</small>
            )}
          </label>
          <label className={`field ${errors.email ? "field-invalid" : ""}`}>
            <span>Work email (used to sign in)</span>
            <input
              type="email"
              value={form.email}
              onChange={(event) => change("email", event.target.value)}
            />
            {errors.email && (
              <small className="field-error">{errors.email}</small>
            )}
          </label>
          <PasswordField
            value={form.password}
            onChange={(event) => change("password", event.target.value)}
            placeholder={
              editing && editing.login_status === "active"
                ? "Leave blank to keep current password"
                : "Set password (min 8 chars)"
            }
            error={errors.password}
            required={!editing || editing.login_status !== "active"}
            label={
              editing && editing.login_status === "active"
                ? "New password (optional)"
                : "Password"
            }
          />
          <label
            className={`field ${errors.department ? "field-invalid" : ""}`}
          >
            <span>Department {form.role === "superadmin" ? "(not required for Superadmin)" : ""}</span>
            <select
              value={form.department}
              onChange={(event) => {
                change("department", event.target.value);
              }}
            >
              <option value="">{form.role === "superadmin" ? "No department" : "Select department"}</option>
              {departments.map((dept) => (
                <option key={dept}>{dept}</option>
              ))}
            </select>
            {errors.department && (
              <small className="field-error">{errors.department}</small>
            )}
          </label>
          <label className="field">
            <span>ERP role</span>
            <select
              value={form.role}
              onChange={(event) => {
                const nextRole = event.target.value;
                setForm({
                  ...form,
                  role: nextRole,
                  ...(nextRole === "superadmin"
                    ? { department: "", assigned_process_id: "" }
                    : {}),
                });
                setErrors({ ...errors, role: "", department: "" });
              }}
            >
              {["employee", "manager", "admin", "superadmin"].map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </label>
          <button className="primary-button compact">
            {editing
              ? editing.login_status === "active"
                ? "Save employee changes"
                : "Activate & create login"
              : "Create employee login"}
          </button>
        </form>
      )}
      <section className="panel table-panel">
        {rows.length ? (
          <table>
            <thead>
              <tr>
                <th>Employee</th>
                <th>Email</th>
                <th>Department</th>
                <th>Role</th>
                <th>Login</th>
                {canManagePeople && <th>Action</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>{row.full_name}</td>
                  <td>{row.email}</td>
                  <td>{row.department || "—"}</td>
                  <td>{row.role}</td>
                  <td>
                    <span className={`work-status ${row.login_status === "active" ? "completed" : "pending"}`}>
                      {row.login_status === "active" ? "Active" : "No login created"}
                    </span>
                  </td>
                  {canManagePeople && (
                    <td>
                      <button className="row-action" onClick={() => editEmployee(row)}>
                        {row.login_status === "active" ? "Edit" : "Create login"}
                      </button>
                      <button className="row-action row-delete" onClick={() => deleteEmployee(row)}>
                        Delete
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">
            <Users size={27} />
            No employee accounts created.
          </div>
        )}
      </section>
    </>
  );
}
function AttendanceModule({ employees, role, department, rows, onMark }) {
  const canMarkAttendance =
    role === "superadmin" ||
    (department === "HR" && ["manager", "admin"].includes(role));
  const [selectedEmpId, setSelectedEmpId] = useState("");
  const [attendanceDate, setAttendanceDate] = useState(
    () => new Date().toISOString().slice(0, 10),
  );
  const [status, setStatus] = useState("full_day");
  const [formError, setFormError] = useState("");

  const employeeOptions = useMemo(
    () =>
      employees.map((emp) => ({
        id: emp.id,
        label: emp.full_name,
        sublabel: `${emp.department || "Super Admin"} · ${emp.role}`,
        keywords: `${emp.full_name} ${emp.department || ""} ${emp.role} ${emp.email}`,
      })),
    [employees],
  );

  const statusLabels = {
    full_day: "Full day",
    half_day: "Half day",
    leave: "Leave",
    present: "Full day",
    absent: "Leave",
  };

  const mark = async (event) => {
    event.preventDefault();
    if (!selectedEmpId) {
      setFormError("Select an employee first.");
      return;
    }
    if (!attendanceDate) {
      setFormError("Select a date.");
      return;
    }
    setFormError("");
    const saved = await onMark({
      employeeId: selectedEmpId,
      date: attendanceDate,
      status,
    });
    if (saved) setFormError("");
  };

  return (
    <>
      <div className="module-heading">
        <div>
          <p>
            Select an employee and date, then mark Full day, Half day, or Leave.
          </p>
        </div>
      </div>
      {canMarkAttendance && (
        <form className="panel crumb-attendance-bar" onSubmit={mark}>
          <SemanticSearchSelect
            label="Employee"
            placeholder="Select or search employee..."
            items={employeeOptions}
            selectedId={selectedEmpId}
            onSelect={(item) => {
              setSelectedEmpId(item ? item.id : "");
              setFormError("");
            }}
          />
          <Field
            label="Date"
            type="date"
            value={attendanceDate}
            onChange={(event) => {
              setAttendanceDate(event.target.value);
              setFormError("");
            }}
          />
          <div className="field">
            <span>Status</span>
            <div className="attendance-pills">
              {[
                ["full_day", "Full day"],
                ["half_day", "Half day"],
                ["leave", "Leave"],
              ].map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={status === value ? "selected" : ""}
                  onClick={() => setStatus(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <button className="primary-button compact">Mark attendance</button>
          {formError && <p className="form-error">{formError}</p>}
        </form>
      )}
      <section className="panel table-panel">
        {rows.length ? (
          <table>
            <thead>
              <tr>
                <th>Employee</th>
                <th>Date</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>{row.employee_name}</td>
                  <td>{row.attendance_date}</td>
                  <td>
                    <span
                      className={`work-status ${
                        row.status === "leave" || row.status === "absent"
                          ? "pending"
                          : "completed"
                      }`}
                    >
                      {statusLabels[row.status] || row.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">
            <CalendarCheck size={27} />
            No attendance entries yet.
          </div>
        )}
      </section>
    </>
  );
}
function FinancialModule({ stats, purchaseOrders }) {
  const purchaseValue = purchaseOrders.reduce(
    (total, order) => total + Number(order.total_amount),
    0,
  );
  return (
    <section className="financial-grid">
      <Stat
        label="Sales recorded"
        value={money.format(stats.sales)}
        icon={<BriefcaseBusiness />}
      />
      <Stat
        label="Expenses recorded"
        value={money.format(stats.expenses)}
        icon={<ReceiptIndianRupee />}
      />
      <Stat
        label="Purchase order value"
        value={money.format(purchaseValue)}
        icon={<ClipboardList />}
      />
      <Stat
        label="Operating balance"
        value={money.format(stats.sales - stats.expenses - purchaseValue)}
        icon={<CircleDollarSign />}
      />
    </section>
  );
}
function ProcessBuilder({ products, employees, onAddProduct, onSavePlan }) {
  const [newProduct, setNewProduct] = useState("");
  const [assignedManagerId, setAssignedManagerId] = useState("");
  const [stepCount, setStepCount] = useState(1);
  const [steps, setSteps] = useState([{ name: "" }]);
  const [visibleStepCount, setVisibleStepCount] = useState(12);
  const [materialMode, setMaterialMode] = useState("automatic");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  const manufacturingManagers = useMemo(
    () =>
      employees.filter(
        (person) =>
          person.department === "Manufacturing" &&
          ["manager", "admin"].includes(person.role) &&
          person.login_status !== "disabled",
      ),
    [employees],
  );

  function setCount(value) {
    const count = Math.max(1, Math.min(50, Number(value) || 1));
    setStepCount(count);
    setSteps((current) =>
      Array.from(
        { length: count },
        (_, index) => current[index] || { name: "" },
      ),
    );
  }
  function updateStep(index, patch) {
    setSteps((current) =>
      current.map((step, stepIndex) =>
        stepIndex === index ? { ...step, ...patch } : step,
      ),
    );
  }
  async function save() {
    if (saving) return;
    if (!newProduct.trim()) {
      setMessage("Enter a new product name first.");
      return;
    }
    if (!assignedManagerId) {
      setMessage("Assign a Manufacturing Manager or Admin to this product.");
      return;
    }
    if (steps.some((step) => !step.name.trim())) {
      setMessage("Give every process step a name.");
      return;
    }
    setSaving(true);
    setMessage("Saving process plan…");
    const product = await onAddProduct({
      name: newProduct.trim(),
      stock: 0,
      price: 0,
    });
    if (!product) {
      setMessage("Could not create the product.");
      setSaving(false);
      return;
    }
    const saved = await onSavePlan(product.id, steps, materialMode, assignedManagerId);
    if (saved) {
      setMessage("Product process plan saved and assigned successfully.");
      setNewProduct("");
      setAssignedManagerId("");
      setCount(1);
      setSteps([{ name: "" }]);
    } else setMessage("Could not save the process plan. Please try again.");
    setSaving(false);
  }
  const visibleSteps = steps.slice(0, visibleStepCount);
  return (
    <>
      <section className="panel process-builder">
        <span className="module-icon">
          <Wrench />
        </span>
        <h3>Product process builder</h3>
        <p>
          Super Admin only: define product processes and assign a Manufacturing Manager or Admin who will own assigning its steps to Manufacturing employees.
        </p>
        <div className="builder-fields builder-fields-3">
          <Field
            label="Product name"
            value={newProduct}
            onChange={(event) => setNewProduct(event.target.value)}
            placeholder="e.g. Precision gear"
          />
          <label className="field">
            <span>Assign Manufacturing Manager / Admin</span>
            <select
              value={assignedManagerId}
              onChange={(event) => setAssignedManagerId(event.target.value)}
            >
              <option value="">Select Manufacturing Manager or Admin</option>
              {manufacturingManagers.map((person) => (
                <option key={person.id} value={person.id}>
                  {person.full_name} ({person.role})
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Number of processes</span>
            <select
              value={stepCount}
              onChange={(event) => setCount(event.target.value)}
            >
              {Array.from({ length: 50 }, (_, index) => (
                <option key={index + 1} value={index + 1}>
                  {index + 1}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="fetch-options">
          <button
            type="button"
            className={materialMode === "automatic" ? "selected" : ""}
            onClick={() => setMaterialMode("automatic")}
          >
            <strong>Automatic material fetch</strong>
            <span>
              Apply automatic inventory material fetching for this product.
            </span>
          </button>
          <button
            type="button"
            className={materialMode === "manual" ? "selected" : ""}
            onClick={() => setMaterialMode("manual")}
          >
            <strong>Manual material fetch</strong>
            <span>Require manual issue of materials for this product.</span>
          </button>
        </div>
        <div className="process-step-editor">
          {visibleSteps.map((step, index) => (
            <div className="step-editor" key={index}>
              <strong>Process {index + 1}</strong>
              <Field
                label="Process name"
                value={step.name}
                onChange={(event) =>
                  updateStep(index, { name: event.target.value })
                }
                placeholder="e.g. CNC machining"
              />
            </div>
          ))}
        </div>
        {steps.length > visibleStepCount && (
          <button
            type="button"
            className="row-action process-more"
            onClick={() => setVisibleStepCount((count) => count + 12)}
          >
            Show more processes
          </button>
        )}
        {visibleStepCount > 12 && (
          <button
            type="button"
            className="row-action process-less"
            onClick={() => setVisibleStepCount(12)}
          >
            Show less
          </button>
        )}
        <button
          type="button"
          className="primary-button compact builder-save"
          onClick={save}
        >
          Save product process plan
        </button>
        {message && <p className="builder-note">{message}</p>}
      </section>
      <section className="panel table-panel">
        <h3>Configured product ownership</h3>
        {products.length ? (
          <table>
            <thead>
              <tr>
                <th>Product</th>
                <th>Assigned Manufacturing Manager / Admin</th>
              </tr>
            </thead>
            <tbody>
              {products.map((prod) => {
                const owner = employees.find((e) => e.id === prod.assigned_manager_id);
                return (
                  <tr key={prod.id}>
                    <td>{prod.name}</td>
                    <td>{owner ? `${owner.full_name} (${owner.role})` : "Unassigned"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <div className="empty">No products created yet.</div>
        )}
      </section>
    </>
  );
}

function Stat({ label, value, icon }) {
  return (
    <section className="stat">
      <span>{icon}</span>
      <p>{label}</p>
      <strong>{value}</strong>
    </section>
  );
}
function RecordModule({
  title,
  sectionTitle,
  description,
  actionLabel = "Add record",
  rows,
  empty,
  fields,
  onAdd,
  columns,
  readOnly = false,
  action,
}) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({});
  const submit = async (event) => {
    event.preventDefault();
    const saved = await onAdd(form);
    if (saved) {
      setOpen(false);
      setForm({});
    }
  };
  return (
    <>
      <div className="module-heading">
        <div>
          <h2>{title}</h2>
          {sectionTitle && <h3 className="section-title">{sectionTitle}</h3>}
          <p>
            {description ||
              (readOnly
                ? "View-only access. Contact a manager to request material changes."
                : "Stored securely in your Supabase workspace.")}
          </p>
        </div>
        {!readOnly && (
          <button
            className="primary-button compact"
            onClick={() => setOpen(!open)}
          >
            <Plus size={17} />
            {actionLabel}
          </button>
        )}
      </div>
      {open && (
        <form className="record-form panel" onSubmit={submit}>
          {fields.map(([key, label, type = "text"]) => (
            <Field
              key={key}
              label={label}
              type={type}
              value={form[key] || ""}
              onChange={(e) => setForm({ ...form, [key]: e.target.value })}
            />
          ))}
          <button className="primary-button compact">Save record</button>
        </form>
      )}
      <section className="panel table-panel">
        {rows.length ? (
          <table>
            <thead>
              <tr>
                {columns.map((column) => (
                  <th key={column}>{column.replaceAll("_", " ")}</th>
                ))}
                {action && <th>Action</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  {columns.map((column) => (
                    <td key={column}>
                      {column.includes("price") ||
                      column.includes("cost") ||
                      column.includes("total") ||
                      column === "amount"
                        ? money.format(row[column] || 0)
                        : row[column] || "—"}
                    </td>
                  ))}
                  {action && <td>{action(row)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="empty">
            <Boxes size={27} />
            {empty}
          </div>
        )}
      </section>
    </>
  );
}
