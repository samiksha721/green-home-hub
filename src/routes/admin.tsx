import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { LogOut } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Logo } from "@/components/Logo";
import { ThemeToggle } from "@/components/ThemeToggle";
import { openSignIn } from "@/components/AuthSheet";
import { VendorReview } from "@/components/admin/VendorReview";
import { InventoryPanel } from "@/components/admin/InventoryPanel";
import { OrdersPanel } from "@/components/admin/OrdersPanel";
import { AccessPanel } from "@/components/admin/AccessPanel";
import { OverviewPanel, type AdminTab } from "@/components/admin/OverviewPanel";
import { claimShopOwnership } from "@/lib/inventory.functions";
import { useSessionUser } from "@/lib/auth";
import { roleLabel, useStaffRoles, type Permission } from "@/lib/staff";

const TABS: { id: AdminTab; label: string; needs: Permission | null }[] = [
  { id: "overview", label: "Overview", needs: null },
  { id: "orders", label: "Orders", needs: "orders" },
  { id: "inventory", label: "Inventory", needs: "catalog" },
  { id: "vendors", label: "Vendors", needs: "catalog" },
  { id: "access", label: "Access", needs: "access" },
];

function isTab(value: unknown): value is AdminTab {
  return TABS.some((t) => t.id === value);
}

export const Route = createFileRoute("/admin")({
  validateSearch: (search: Record<string, unknown>): { tab?: AdminTab } =>
    isTab(search["tab"]) ? { tab: search["tab"] } : {},
  head: () => ({
    meta: [{ title: "Admin — Roots" }, { name: "robots", content: "noindex" }],
  }),
  component: Admin,
});

function Admin() {
  const { user, ready } = useSessionUser();
  const { roles, loading, can, refresh } = useStaffRoles();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const [adminExists, setAdminExists] = useState<boolean | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState("");

  const isStaff = roles.length > 0;
  const tabs = TABS.filter((t) => !t.needs || can(t.needs));
  const tab: AdminTab =
    search.tab && tabs.some((t) => t.id === search.tab) ? search.tab : "overview";
  const openTab = (next: AdminTab) =>
    navigate({ search: next === "overview" ? {} : { tab: next }, replace: true });

  // Signed in without a role: is this a brand-new shop that still needs its first admin?
  useEffect(() => {
    if (!user || loading || isStaff) return;
    supabase.rpc("has_any_admin").then(({ data }) => setAdminExists(Boolean(data)));
  }, [user, loading, isStaff]);

  const claim = async () => {
    setClaiming(true);
    setClaimError("");
    try {
      const res = await claimShopOwnership();
      if (res.status === "taken")
        setClaimError("Someone has already set up this shop. Ask them to give you access.");
      await refresh();
    } catch (e) {
      setClaimError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setClaiming(false);
    }
  };

  let body: ReactNode;
  if (!ready || (user && loading)) {
    body = <p className="text-sm text-ink/55">Loading…</p>;
  } else if (!user) {
    body = (
      <Gate
        title="Roots admin"
        text="This area is for the Roots team. Sign in with the account you were given access on."
      >
        <button onClick={() => openSignIn("to open the admin area")} className={primaryBtn}>
          Log in
        </button>
      </Gate>
    );
  } else if (!isStaff) {
    body =
      adminExists === false ? (
        <Gate
          title="Set up your shop"
          text="You're the first account here. Claim the shop to become its admin — you can then give your team access from the Access tab."
        >
          <button onClick={claim} disabled={claiming} className={primaryBtn}>
            {claiming ? "Setting up…" : "Claim the shop"}
          </button>
          {claimError && <p className="mt-3 text-sm text-terra">{claimError}</p>}
        </Gate>
      ) : (
        <Gate
          title="You don't have access yet"
          text={`Ask a Roots admin to give access to ${user.email ?? "your email"} from the Access tab. Once they do, refresh this page.`}
        >
          <button onClick={() => void refresh()} className={secondaryBtn}>
            Refresh
          </button>
        </Gate>
      );
  } else {
    body = (
      <>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-medium uppercase tracking-[0.2em] text-terra">Roots admin</p>
            <h1 className="mt-1 font-display text-4xl font-semibold tracking-tight">
              {TABS.find((t) => t.id === tab)?.label}
            </h1>
          </div>
          <p className="text-sm text-ink/55">Your access: {roles.map(roleLabel).join(", ")}</p>
        </div>

        <nav
          aria-label="Admin sections"
          className="mt-6 flex gap-1 overflow-x-auto rounded-full border border-ink/10 bg-surface/60 p-1"
        >
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => openTab(t.id)}
              aria-current={tab === t.id ? "page" : undefined}
              className={`shrink-0 rounded-full px-4 py-2 text-sm font-medium transition ${
                tab === t.id ? "bg-ink text-cream" : "text-ink/65 hover:text-ink"
              }`}
            >
              {t.label}
            </button>
          ))}
        </nav>

        <div className="mt-6">
          {tab === "overview" && <OverviewPanel can={can} onOpen={openTab} />}
          {tab === "orders" && <OrdersPanel />}
          {tab === "inventory" && <InventoryPanel />}
          {tab === "vendors" && <VendorReview />}
          {tab === "access" && <AccessPanel myUserId={user.id} onChanged={() => void refresh()} />}
        </div>
      </>
    );
  }

  return (
    <div className="min-h-screen bg-cream font-body text-ink antialiased selection:bg-sage/20">
      <header className="sticky top-0 z-30 px-3 pt-3 sm:px-6">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 rounded-full border border-ink/10 bg-surface/85 py-2 pl-2.5 pr-2 shadow-lg shadow-ink/5 backdrop-blur-xl">
          <Link
            to="/"
            className="flex items-center gap-2.5 rounded-full pr-2"
            aria-label="Roots home"
          >
            <Logo />
            <span className="mt-1 font-display text-xs italic text-ink/45">admin</span>
          </Link>
          <div className="flex items-center gap-1.5">
            <ThemeToggle />
            <Link
              to="/"
              className="rounded-full px-3 py-2 text-sm text-ink/60 transition hover:text-ink"
            >
              Shop
            </Link>
            {user && (
              <button
                onClick={() => supabase.auth.signOut()}
                className="flex items-center gap-1.5 rounded-full px-3 py-2 text-sm text-ink/60 transition hover:text-ink"
              >
                <LogOut className="size-4" />
                <span className="hidden sm:inline">Sign out</span>
              </button>
            )}
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-6 pb-24 pt-10">{body}</main>
    </div>
  );
}

const primaryBtn =
  "mt-5 inline-block rounded-full bg-ink px-6 py-3 text-sm font-medium text-cream transition hover:bg-ink/90 disabled:opacity-50";
const secondaryBtn =
  "mt-5 inline-block rounded-full border border-ink/15 px-6 py-3 text-sm font-medium transition hover:border-ink/30";

function Gate({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <div className="mx-auto max-w-lg rounded-3xl border border-ink/5 bg-surface/60 p-8 text-center backdrop-blur-xl">
      <h1 className="font-display text-2xl font-semibold tracking-tight">{title}</h1>
      <p className="mx-auto mt-2 max-w-[46ch] text-sm leading-relaxed text-ink/60">{text}</p>
      {children}
    </div>
  );
}
