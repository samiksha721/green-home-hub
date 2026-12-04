import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { formatINR } from "@/lib/format";
import type { Permission } from "@/lib/staff";

export type AdminTab = "overview" | "orders" | "inventory" | "vendors" | "access";

interface Tile {
  label: string;
  value: string;
  hint: string;
  tab: AdminTab;
  attention?: boolean;
}

function startOfDay(daysAgo = 0): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return d.toISOString();
}

/** At-a-glance numbers for whatever the signed-in staff member can act on. */
export function OverviewPanel({
  can,
  onOpen,
}: {
  can: (p: Permission) => boolean;
  onOpen: (tab: AdminTab) => void;
}) {
  const [tiles, setTiles] = useState<Tile[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const out: Tile[] = [];
      try {
        if (can("orders")) {
          const { data, error: e } = await supabase
            .from("orders")
            .select("status, total, created_at")
            .gte("created_at", startOfDay(6));
          if (e) throw e;
          const rows = data ?? [];
          const live = rows.filter((o) => o.status !== "cancelled");
          const today = live.filter((o) => o.created_at >= startOfDay(0));
          const sum = (xs: typeof rows) => xs.reduce((s, o) => s + Number(o.total), 0);
          const waiting = rows.filter((o) => o.status === "placed").length;
          out.push(
            {
              label: "New orders to confirm",
              value: String(waiting),
              hint: "Waiting for you",
              tab: "orders",
              attention: waiting > 0,
            },
            {
              label: "Out for delivery",
              value: String(rows.filter((o) => o.status === "out_for_delivery").length),
              hint: "On the road now",
              tab: "orders",
            },
            {
              label: "Orders today",
              value: String(today.length),
              hint: `${formatINR(sum(today))} today`,
              tab: "orders",
            },
            {
              label: "Last 7 days",
              value: formatINR(sum(live)),
              hint: `${live.length} orders, excluding cancelled`,
              tab: "orders",
            },
          );
        }
        if (can("catalog")) {
          const [v, l, s] = await Promise.all([
            supabase
              .from("vendors")
              .select("user_id", { count: "exact", head: true })
              .eq("status", "pending"),
            supabase
              .from("plants")
              .select("id", { count: "exact", head: true })
              .not("vendor_id", "is", null)
              .eq("status", "pending"),
            supabase
              .from("plants")
              .select("name, stock")
              .is("vendor_id", null)
              .eq("active", true)
              .lte("stock", 3),
          ]);
          const e = v.error ?? l.error ?? s.error;
          if (e) throw e;
          const low = s.data ?? [];
          out.push(
            {
              label: "Vendors to review",
              value: String(v.count ?? 0),
              hint: "New nursery sign-ups",
              tab: "vendors",
              attention: (v.count ?? 0) > 0,
            },
            {
              label: "Listings to review",
              value: String(l.count ?? 0),
              hint: "New or edited vendor plants",
              tab: "vendors",
              attention: (l.count ?? 0) > 0,
            },
            {
              label: "Low or sold out",
              value: String(low.length),
              hint: low.length
                ? low
                    .slice(0, 3)
                    .map((p) => `${p.name} (${p.stock})`)
                    .join(", ")
                : "All Roots plants have 4+",
              tab: "inventory",
              attention: low.length > 0,
            },
          );
        }
        if (!cancelled) setTiles(out);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Couldn't load the overview.");
      }
    })();
    return () => {
      cancelled = true;
    };
    // `can` is derived from roles, which are fixed while this tab is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (error) return <p className="rounded-xl bg-terra/10 px-3 py-2 text-sm text-terra">{error}</p>;
  if (!tiles) return <p className="text-sm text-ink/55">Loading…</p>;

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {tiles.map((t) => (
        <button
          key={t.label}
          onClick={() => onOpen(t.tab)}
          className={`rounded-3xl border p-5 text-left backdrop-blur-xl transition hover:-translate-y-0.5 ${
            t.attention ? "border-terra/30 bg-terra/5" : "border-ink/5 bg-surface/60"
          }`}
        >
          <p className="text-xs font-medium uppercase tracking-[0.14em] text-ink/50">{t.label}</p>
          <p
            className={`mt-2 font-display text-3xl font-semibold ${t.attention ? "text-terra" : ""}`}
          >
            {t.value}
          </p>
          <p className="mt-1 truncate text-xs text-ink/55">{t.hint}</p>
        </button>
      ))}
    </div>
  );
}
