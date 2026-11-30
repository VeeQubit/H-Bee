import MedicalRecordsPage from "./MedicalRecordsPage";
import PatientsPage from "./PatientsPage";
import DepartmentsDoctorsPage from "./DepartmentsDoctorsPage";
import { useCallback, useEffect, useMemo, useState } from "react";
import AppointmentsPage from "./AppointmentsPage";
import AdmissionsPage from "./AdmissionsPage";
import LaboratoryPage from "./LaboratoryPage";
import PharmacyPage from "./PharmacyPage";
import StaffPage from "./StaffPage";
import BillingPage from "./BillingPage";
import axios from "axios";
import {
  Activity,
  AlertCircle,
  ArrowRight,
  Bell,
  CalendarDays,
  ChevronDown,
  ClipboardList,
  Eye,
  EyeOff,
  FlaskConical,
  LayoutDashboard,
  LockKeyhole,
  LogOut,
  Menu,
  Pill,
  Search,
  ShieldCheck,
  UserRound,
  Users,
  Wallet,
  X,

  Building2,

  Stethoscope,
  BedDouble,
} from "lucide-react";

const api = axios.create({
  baseURL: "http://localhost:5000/api",
  withCredentials: true,
  headers: { "Content-Type": "application/json" },
});

type StaffUser = {
  id?: string;
  username?: string;
  email?: string;
  name?: string;
  roles?: Array<string | { code?: string; name?: string; permissions?: string[] }>;
  permissions?: string[];
};

type Session = {
  accessToken: string;
  user: StaffUser;
};

let accessToken: string | null = null;
let restorePromise: Promise<Session | null> | null = null;

function payloadOf(response: { data: any }) {
  return response.data?.data ?? response.data;
}

function tokenOf(value: any): string | null {
  return value?.accessToken ?? value?.data?.accessToken ?? null;
}

async function getCurrentUser(token: string): Promise<StaffUser> {
  const response = await api.get("/auth/me", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const result = payloadOf(response);
  return result.user ?? result;
}

async function restoreSession(): Promise<Session | null> {
  if (restorePromise) return restorePromise;

  restorePromise = (async () => {
    try {
      const response = await api.post("/auth/refresh");
      const token = tokenOf(payloadOf(response));

      if (!token) return null;

      const user = await getCurrentUser(token);
      accessToken = token;
      return { accessToken: token, user };
    } catch {
      accessToken = null;
      return null;
    } finally {
      restorePromise = null;
    }
  })();

  return restorePromise;
}

async function signIn(username: string, password: string): Promise<Session> {
  const response = await api.post("/auth/login", { username, password });
  let token = tokenOf(payloadOf(response));

  if (!token) {
    const refreshed = await api.post("/auth/refresh");
    token = tokenOf(payloadOf(refreshed));
  }

  if (!token) {
    throw new Error("The server did not return an access token.");
  }

  const user = await getCurrentUser(token);
  accessToken = token;

  return { accessToken: token, user };
}

async function signOut() {
  try {
    await api.post("/auth/logout", null, {
      headers: accessToken
        ? { Authorization: `Bearer ${accessToken}` }
        : undefined,
    });
  } finally {
    accessToken = null;
  }
}

const navigation = [
  { label: "Overview", icon: LayoutDashboard, permission: "dashboard.read" },
  { label: "Patients", icon: Users, permission: "patients.read" },
  { label: "Departments", icon: Building2, permission: "departments.read" },
  { label: "Doctors", icon: Stethoscope, permission: "doctors.read" },
  { label: "Appointments", icon: CalendarDays, permission: "appointments.read" },
  { label: "Admissions", icon: BedDouble, permission: "admissions.read" },
  { label: "Medical records", icon: ClipboardList, permission: "medical_records.read" },
  { label: "Laboratory", icon: FlaskConical, permission: "laboratory.read" },
  { label: "Pharmacy", icon: Pill, permission: "pharmacy.read" },
  { label: "Billing", icon: Wallet, permission: "billing.read" },
  { label: "Staff", icon: UserRound, permission: "staff.manage" },
];

function getPermissions(user: StaffUser): string[] {
  const direct = user.permissions ?? [];
  const fromRoles = (user.roles ?? []).flatMap((role) =>
    typeof role === "string" ? [] : role.permissions ?? [],
  );
  return [...new Set([...direct, ...fromRoles])];
}

function getRoleNames(user: StaffUser): string {
  return (user.roles ?? [])
    .map((role) => typeof role === "string" ? role : role.name ?? role.code ?? "")
    .filter(Boolean)
    .join(" Ã‚Â· ") || "Hospital Staff";
}

function LoginScreen({
  onLogin,
}: {
  onLogin: (username: string, password: string) => Promise<void>;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setLoading(true);

    try {
      await onLogin(username.trim(), password);
    } catch (err: any) {
      setError(
        err.response?.data?.message ||
        err.message ||
        "Unable to sign in. Please check your details and try again.",
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="login-layout">
      <section className="login-brand-panel">
        <div className="brand-lockup">
          <div className="brand-symbol"><Activity size={25} strokeWidth={2.6} /></div>
          <span>H-Bee<span className="brand-dot">.</span></span>
        </div>

        <div className="brand-message">
          <span className="eyebrow"><span className="eyebrow-dot" /> HOSPITAL MANAGEMENT SYSTEM</span>
          <h1>Care begins with<br /><span>better coordination.</span></h1>
          <p>A connected workspace for hospital teams to coordinate care, manage operations and make every interaction count.</p>
        </div>

        <div className="brand-footer">
          <ShieldCheck size={17} />
          <span>Private staff workspace Ã‚Â· Secure access</span>
        </div>
        <div className="brand-decoration brand-decoration-one" />
        <div className="brand-decoration brand-decoration-two" />
      </section>

      <section className="login-form-panel">
        <div className="login-top-note">STAFF PORTAL <span>Ã¢â‚¬Â¢</span> INTERNAL ACCESS</div>

        <div className="login-card">
          <div className="login-icon"><LockKeyhole size={23} /></div>
          <p className="form-kicker">WELCOME BACK</p>
          <h2>Sign in to H-Bee</h2>
          <p className="form-description">Enter your hospital staff credentials to continue.</p>

          <form onSubmit={submit}>
            <label htmlFor="username">Username</label>
            <div className="field-wrap">
              <UserRound size={18} />
              <input
                id="username"
                autoComplete="username"
                placeholder="Enter your username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                required
                autoFocus
              />
            </div>

            <div className="password-label-row">
              <label htmlFor="password">Password</label>
            </div>
            <div className="field-wrap">
              <LockKeyhole size={18} />
              <input
                id="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                placeholder="Enter your password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
              <button
                className="password-toggle"
                type="button"
                onClick={() => setShowPassword((value) => !value)}
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>

            {error && (
              <div className="login-error" role="alert">
                <AlertCircle size={17} />
                <span>{error}</span>
              </div>
            )}

            <button className="login-submit" type="submit" disabled={loading}>
              {loading ? "Signing in..." : "Sign in securely"}
              {!loading && <ArrowRight size={18} />}
            </button>
          </form>

          <div className="login-security-note">
            <ShieldCheck size={16} />
            <span>Your session is protected with secure authentication.</span>
          </div>
        </div>

        <footer className="login-footer">
          <span>Ã‚Â© {new Date().getFullYear()} H-Bee Hospital Management System</span>
          <span>Authorized staff only</span>
        </footer>
      </section>
    </main>
  );
}

function Dashboard({
  user,
  token,
  onLogout,
}: {
  user: StaffUser;
  token: string;
  onLogout: () => void;
}) {
  const [activePage, setActivePage] = useState("Overview");
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const permissions = useMemo(() => getPermissions(user), [user]);

  const visibleNavigation = navigation.filter((item) => {
    const permissionGroups: Record<string, string[]> = {
      Admissions: [
        "admissions.read",
        "admissions.manage",
        "admissions.create",
        "admissions.update",
      ],
      Appointments: [
        "appointments.read",
        "appointments.manage",
        "appointments.update",
      ],
      Laboratory: ["laboratory.read", "laboratory.manage"],
      Pharmacy: ["pharmacy.read", "pharmacy.manage"],
      Billing: ["billing.read", "billing.manage", "payments.manage"],
    };

    const requiredPermissions = permissionGroups[item.label];

    return requiredPermissions
      ? requiredPermissions.some((permission) =>
        permissions.includes(permission),
      )
      : permissions.includes(item.permission);
  });
  const displayName = user.name || user.username || "Staff member";
  const roleNames = getRoleNames(user);

  return (
    <div className="app-shell">
      <aside className={`sidebar ${sidebarOpen ? "sidebar-open" : ""}`}>
        <div className="sidebar-brand">
          <div className="brand-symbol"><Activity size={22} strokeWidth={2.6} /></div>
          <span>H-Bee<span className="brand-dot">.</span></span>
          <button className="mobile-close" onClick={() => setSidebarOpen(false)} aria-label="Close menu"><X size={20} /></button>
        </div>

        <div className="sidebar-section-label">WORKSPACE</div>
        <nav className="side-navigation">
          {visibleNavigation.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.label}
                className={`nav-item ${activePage === item.label ? "nav-active" : ""}`}
                onClick={() => {
                  setActivePage(item.label);
                  setSidebarOpen(false);
                }}
              >
                <Icon size={18} />
                <span>{item.label}</span>
                {activePage === item.label && <span className="nav-indicator" />}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-bottom">
          <div className="sidebar-help">
            <div className="help-icon"><ShieldCheck size={18} /></div>
            <strong>Secure workspace</strong>
            <p>Access is managed by your hospital administrator.</p>
          </div>
          <button className="logout-button" onClick={onLogout}>
            <LogOut size={18} /> Sign out
          </button>
        </div>
      </aside>

      {sidebarOpen && <button className="sidebar-backdrop" onClick={() => setSidebarOpen(false)} aria-label="Close navigation" />}

      <main className="dashboard-main">
        <header className="topbar">
          <div className="topbar-left">
            <button className="mobile-menu" onClick={() => setSidebarOpen(true)} aria-label="Open menu"><Menu size={21} /></button>
            <div className="breadcrumb">Workspace <span>/</span> <strong>{activePage}</strong></div>
          </div>
          <div className="topbar-right">
            <div className="system-status"><span /> System workspace</div>
            <button className="icon-button" aria-label="Notifications"><Bell size={19} /></button>
            <div className="profile-divider" />
            <div className="profile-summary">
              <div className="avatar">{displayName.slice(0, 1).toUpperCase()}</div>
              <div className="profile-copy"><strong>{displayName}</strong><span>{roleNames}</span></div>
              <ChevronDown size={16} />
            </div>
          </div>
        </header>

        <div className="dashboard-content">
          <div className="welcome-row">
            <div>
              <p className="page-kicker">HOSPITAL OPERATIONS</p>
              <h1>{activePage === "Overview" ? "Good to have you back." : activePage}</h1>
              <p className="welcome-subtitle">
                {activePage === "Overview"
                  ? "Your H-Bee workspace is ready. Choose a workspace area to get started."
                  : `The ${activePage.toLowerCase()} workspace is ready for your authorized access.`}
              </p>
            </div>
            <div className="date-chip"><CalendarDays size={17} /> {new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short", year: "numeric" })}</div>
          </div>

          {activePage === "Overview" ? (
            <>
              <section className="dashboard-intro-card">
                <div className="intro-icon"><Activity size={24} /></div>
                <div>
                  <span className="intro-label">H-BEE STAFF WORKSPACE</span>
                  <h2>One connected view of hospital operations.</h2>
                  <p>Use the navigation to access the areas available to your staff role. Patient and operational data will appear here as the modules are connected.</p>
                </div>
                <div className="intro-watermark"><Activity size={110} /></div>
              </section>

              <div className="section-heading">
                <div><h2>Your workspace</h2><p>Modules available to your account</p></div>
                <span className="access-count">{visibleNavigation.length} accessible areas</span>
              </div>

              <div className="module-grid">
                {visibleNavigation.filter((item) => item.label !== "Overview").map((item) => {
                  const Icon = item.icon;
                  return (
                    <button className="module-card" key={item.label} onClick={() => setActivePage(item.label)}>
                      <div className="module-icon"><Icon size={21} /></div>
                      <div className="module-card-copy"><strong>{item.label}</strong><span>Open workspace</span></div>
                      <ArrowRight size={17} className="module-arrow" />
                    </button>
                  );
                })}
              </div>
            </>
          ) : activePage === "Patients" ? (
            <PatientsPage token={token} permissions={permissions} />
          ) : activePage === "Departments" || activePage === "Doctors" ? (
            <DepartmentsDoctorsPage token={token} permissions={permissions} />
          ) : activePage === "Appointments" ? (
            <AppointmentsPage token={token} permissions={permissions} />
          ) : activePage === "Admissions" ? (
            <AdmissionsPage token={token} permissions={permissions} />
          ) : activePage === "Laboratory" ? (
              <LaboratoryPage
              token={token}
              permissions={permissions}
              roles={user.roles ?? []}
            />
          ) : activePage === "Pharmacy" ? (
              <PharmacyPage
              token={token}
              permissions={permissions}
            />


          ) : activePage === "Medical records" ? (
            <MedicalRecordsPage
              token={token}
              permissions={permissions}
              roles={user.roles ?? []}
            />
          ) : activePage === "Billing" ? (
            <BillingPage token={token} />

          ) : activePage === "Staff" ? (
            <StaffPage token={token} />

          ) : (
            <section className="module-placeholder">
              <div className="module-placeholder-icon">
                {(() => {
                  const Icon = visibleNavigation.find((item) => item.label === activePage)?.icon ?? Search;
                  return <Icon size={28} />;
                })()}
              </div>
              <p className="page-kicker">WORKSPACE MODULE</p>
              <h2>{activePage}</h2>
              <p>This module is part of the H-Bee implementation roadmap. Its operational screens and workflows will be connected in the next development milestones.</p>
              <button className="back-overview" onClick={() => setActivePage("Overview")}>Back to overview <ArrowRight size={16} /></button>
            </section>
          )}

          <footer className="dashboard-footer">
            <span>H-Bee Hospital Management System</span>
            <span><ShieldCheck size={14} /> Authorized staff workspace</span>
          </footer>
        </div>
      </main>
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);

  useEffect(() => {
    let mounted = true;

    restoreSession()
      .then((restored) => {
        if (mounted) setSession(restored);
      })
      .finally(() => {
        if (mounted) setCheckingSession(false);
      });

    return () => {
      mounted = false;
    };
  }, []);

  const handleLogin = useCallback(async (username: string, password: string) => {
    const result = await signIn(username, password);
    setSession(result);
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await signOut();
    } catch (error) {
      console.error("Server logout request failed:", error);
    } finally {
      setSession(null);
    }
  }, []);

  if (checkingSession) {
    return (
      <div className="app-loading">
        <div className="loading-mark"><Activity size={24} /></div>
        <span>Preparing your secure workspace...</span>
      </div>
    );
  }

  return session
    ? <Dashboard user={session.user} token={session.accessToken} onLogout={handleLogout} />
    : <LoginScreen onLogin={handleLogin} />;
}
