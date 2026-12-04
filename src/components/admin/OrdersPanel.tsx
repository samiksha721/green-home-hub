import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, Download, Phone, RefreshCw, Search } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { formatINR } from "@/lib/format";
import { LOCALITY_NAMES } from "@/lib/localities";
import { downloadCsv } from "@/lib/staff";

interface OrderItem {
  name: string;
  quantity: number;
  unit_price: number;
}

interface Order {
  id: string;
  order_number: string;
  status: string;
  contact_name: string;
  phone: string;
  address_line: string;
  locality: string;
  pincode: string;
  delivery_notes: string;
  payment_method: string;
  subtotal: number;
  delivery_fee: number;
  total: number;
  created_at: string;
  order_items: OrderItem[];
}

const STATUS_LABEL: Record<string, string> = {
  placed: "New",
  confirmed: "Confirmed",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

const STATUS_STYLE: Record<string, string> = {
  placed: "bg-terra/15 text-terra",
  confirmed: "bg-sagelight text-ink/75",
  out_for_delivery: "bg-sage/15 text-sage",
  delivered: "bg-ink/5 text-ink/60",
  cancelled: "bg-ink/5 text-ink/40 line-through",
};

const NEXT_STEP: Record<string, { status: string; label: string }> = {
  placed: { status: "confirmed", label: "Confirm order" },
  confirmed: { status: "out_for_delivery", label: "Out for delivery" },
  out_for_delivery: { status: "delivered", label: "Mark delivered" },
};

const PAYMENT_LABEL: Record<string, string> = {
  cod: "Cash on delivery",
  upi_on_delivery: "UPI on delivery",
};

type View = "active" | "delivered" | "cancelled" | "all";
const VIEWS: { id: View; label: string; statuses: string[] }[] = [
  { id: "active", label: "Active", statuses: ["placed", "confirmed", "out_for_delivery"] },
  { id: "delivered", label: "Delivered", statuses: ["delivered"] },
  { id: "cancelled", label: "Cancelled", statuses: ["cancelled"] },
  { id: "all", label: "All", statuses: [] },
];

type Period = "today" | "7d" | "30d" | "all";
const PERIODS: { id: Period; label: string; days: number | null }[] = [
  { id: "today", label: "Today", days: 0 },
  { id: "7d", label: "Last 7 days", days: 7 },
  { id: "30d", label: "Last 30 days", days: 30 },
  { id: "all", label: "All time", days: null },
];

function since(period: Period): Date | null {
  const days = PERIODS.find((p) => p.id === period)?.days;
  if (days === null || days === undefined) return null;
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - days);
  return d;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  });

/** Every order, for staff with the Orders permission. */
export function OrdersPanel() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [view, setView] = useState<View>("active");
  const [period, setPeriod] = useState<Period>("30d");
  const [area, setArea] = useState("");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [confirmCancel, setConfirmCancel] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const start = since(period);
    let q = supabase
      .from("orders")
      .select(
        "id, order_number, status, contact_name, phone, address_line, locality, pincode, delivery_notes, payment_method, subtotal, delivery_fee, total, created_at, order_items(name, quantity, unit_price)",
      )
      .order("created_at", { ascending: false })
      .limit(500);
    if (start) q = q.gte("created_at", start.toISOString());
    const { data, error: loadError } = await q;
    setLoading(false);
    if (loadError) return setError(loadError.message);
    setError("");
    setOrders(
      (data ?? []).map((o) => ({
        ...o,
        subtotal: Number(o.subtotal),
        delivery_fee: Number(o.delivery_fee),
        total: Number(o.total),
        order_items: o.order_items.map((i) => ({ ...i, unit_price: Number(i.unit_price) })),
      })),
    );
  }, [period]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 60_000);
    return () => clearInterval(t);
  }, [refresh]);

  const counts = useMemo(() => {
    const c: Record<View, number> = { active: 0, delivered: 0, cancelled: 0, all: orders.length };
    for (const o of orders) {
      for (const v of VIEWS) if (v.statuses.includes(o.status)) c[v.id]++;
    }
    return c;
  }, [orders]);

  const shown = useMemo(() => {
    const statuses = VIEWS.find((v) => v.id === view)!.statuses;
    const q = query.trim().toLowerCase();
    const digits = q.replace(/\D/g, "");
    return orders.filter(
      (o) =>
        (!statuses.length || statuses.includes(o.status)) &&
        (!area || o.locality === area) &&
        (!q ||
          o.order_number.toLowerCase().includes(q) ||
          o.contact_name.toLowerCase().includes(q) ||
          (digits.length > 0 && o.phone.includes(digits))),
    );
  }, [orders, view, area, query]);

  const move = async (order: Order, status: string) => {
    setBusy(order.id);
    setError("");
    const { error: rpcError } = await supabase.rpc("set_order_status", {
      p_order_id: order.id,
      p_status: status,
    });
    setBusy("");
    setConfirmCancel(null);
    if (rpcError) return setError(rpcError.message);
    await refresh();
  };

  const exportCsv = () =>
    downloadCsv(
      `roots-orders-${new Date().toISOString().slice(0, 10)}.csv`,
      [
        "Order",
        "Placed",
        "Status",
        "Customer",
        "Phone",
        "Address",
        "Area",
        "PIN",
        "Payment",
        "Items",
        "Subtotal",
        "Delivery",
        "Total",
        "Notes",
      ],
      shown.map((o) => [
        o.order_number,
        new Date(o.created_at).toLocaleString("en-IN"),
        STATUS_LABEL[o.status] ?? o.status,
        o.contact_name,
        o.phone,
        o.address_line,
        o.locality,
        o.pincode,
        PAYMENT_LABEL[o.payment_method] ?? o.payment_method,
        o.order_items.map((i) => `${i.quantity} x ${i.name}`).join("; "),
        o.subtotal,
        o.delivery_fee,
        o.total,
        o.delivery_notes,
      ]),
    );

  const selectClass =
    "rounded-full border border-ink/10 bg-surface/70 px-3 py-2 text-sm outline-none focus:border-sage";

  return (
    <section className="rounded-3xl border border-ink/5 bg-surface/60 p-6 backdrop-blur-xl">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-semibold tracking-tight">Orders</h2>
          <p className="text-sm text-ink/55">
            Updates every minute. Customers see each status change on My orders.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => void refresh()}
            className="flex items-center gap-1.5 rounded-full border border-ink/10 bg-surface/60 px-3.5 py-2 text-sm font-medium transition hover:border-ink/30"
          >
            <RefreshCw className="size-4" /> Refresh
          </button>
          <button
            onClick={exportCsv}
            disabled={!shown.length}
            className="flex items-center gap-1.5 rounded-full border border-ink/10 bg-surface/60 px-3.5 py-2 text-sm font-medium transition hover:border-ink/30 disabled:opacity-40"
          >
            <Download className="size-4" /> Export CSV
          </button>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap gap-1.5" role="tablist" aria-label="Order status">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            role="tab"
            aria-selected={view === v.id}
            onClick={() => setView(v.id)}
            className={`rounded-full px-3.5 py-1.5 text-sm font-medium transition ${
              view === v.id
                ? "bg-ink text-cream"
                : "border border-ink/10 bg-surface/60 text-ink/65 hover:border-ink/30"
            }`}
          >
            {v.label} <span className="opacity-60">{counts[v.id]}</span>
          </button>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink/40" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Order number, name or phone"
            aria-label="Search orders"
            className="w-full rounded-full border border-ink/10 bg-surface/70 py-2 pl-9 pr-3 text-sm outline-none focus:border-sage"
          />
        </label>
        <select
          value={area}
          onChange={(e) => setArea(e.target.value)}
          aria-label="Area"
          className={selectClass}
        >
          <option value="">All areas</option>
          {LOCALITY_NAMES.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <select
          value={period}
          onChange={(e) => setPeriod(e.target.value as Period)}
          aria-label="Period"
          className={selectClass}
        >
          {PERIODS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </div>

      {error && <p className="mt-4 rounded-xl bg-terra/10 px-3 py-2 text-sm text-terra">{error}</p>}

      {loading ? (
        <p className="mt-6 text-sm text-ink/55">Loading orders…</p>
      ) : shown.length === 0 ? (
        <p className="mt-6 rounded-2xl border border-dashed border-ink/15 p-8 text-center text-sm text-ink/55">
          No orders match these filters.
        </p>
      ) : (
        <ul className="mt-5 space-y-2.5">
          {shown.map((o) => {
            const expanded = open === o.id;
            const next = NEXT_STEP[o.status];
            return (
              <li
                key={o.id}
                className="overflow-hidden rounded-2xl border border-ink/5 bg-surface/70"
              >
                <button
                  onClick={() => setOpen(expanded ? null : o.id)}
                  aria-expanded={expanded}
                  className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-left transition hover:bg-sage/5"
                >
                  <span className="font-display text-base font-semibold">{o.order_number}</span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLE[o.status] ?? ""}`}
                  >
                    {STATUS_LABEL[o.status] ?? o.status}
                  </span>
                  <span className="text-sm text-ink/60">
                    {o.contact_name} · {o.locality}
                  </span>
                  <span className="ml-auto flex items-center gap-3 text-sm">
                    <span className="text-ink/50">{when(o.created_at)}</span>
                    <span className="font-semibold">{formatINR(o.total)}</span>
                    <ChevronDown
                      className={`size-4 text-ink/40 transition ${expanded ? "rotate-180" : ""}`}
                    />
                  </span>
                </button>

                {expanded && (
                  <div className="grid gap-4 border-t border-ink/5 px-4 py-4 text-sm md:grid-cols-2">
                    <div>
                      <p className="text-xs font-medium uppercase tracking-wider text-ink/45">
                        Deliver to
                      </p>
                      <p className="mt-1 font-medium">{o.contact_name}</p>
                      <a
                        href={`tel:+91${o.phone}`}
                        className="mt-0.5 inline-flex items-center gap-1 text-terra hover:text-terra/80"
                      >
                        <Phone className="size-3.5" /> +91 {o.phone.slice(0, 5)} {o.phone.slice(5)}
                      </a>
                      <p className="mt-1 text-ink/70">
                        {o.address_line}, {o.locality} {o.pincode}
                      </p>
                      {o.delivery_notes && (
                        <p className="mt-1 text-ink/55">Note: {o.delivery_notes}</p>
                      )}
                      <p className="mt-2 text-ink/60">
                        {PAYMENT_LABEL[o.payment_method] ?? o.payment_method}
                      </p>
                    </div>
                    <div>
                      <p className="text-xs font-medium uppercase tracking-wider text-ink/45">
                        Items
                      </p>
                      <ul className="mt-1 space-y-0.5">
                        {o.order_items.map((i, n) => (
                          <li key={n} className="flex justify-between gap-3">
                            <span>
                              {i.quantity} × {i.name}
                            </span>
                            <span className="text-ink/60">
                              {formatINR(i.unit_price * i.quantity)}
                            </span>
                          </li>
                        ))}
                      </ul>
                      <p className="mt-2 flex justify-between border-t border-ink/5 pt-2 text-ink/60">
                        <span>Delivery</span>
                        <span>{o.delivery_fee ? formatINR(o.delivery_fee) : "Free"}</span>
                      </p>
                      <p className="flex justify-between font-semibold">
                        <span>Total</span>
                        <span>{formatINR(o.total)}</span>
                      </p>
                    </div>

                    {next && (
                      <div className="flex flex-wrap items-center gap-2 md:col-span-2">
                        <button
                          onClick={() => move(o, next.status)}
                          disabled={busy === o.id}
                          className="rounded-full bg-ink px-4 py-2 text-sm font-medium text-cream transition hover:bg-ink/90 disabled:opacity-50"
                        >
                          {next.label}
                        </button>
                        {confirmCancel === o.id ? (
                          <span className="flex items-center gap-2 text-sm">
                            Cancel {o.order_number}? Stock goes back on sale.
                            <button
                              onClick={() => move(o, "cancelled")}
                              disabled={busy === o.id}
                              className="rounded-full bg-terra px-3 py-1.5 text-xs font-medium text-cream disabled:opacity-50"
                            >
                              Yes, cancel
                            </button>
                            <button
                              onClick={() => setConfirmCancel(null)}
                              className="text-xs text-ink/55 hover:text-ink"
                            >
                              Keep order
                            </button>
                          </span>
                        ) : (
                          <button
                            onClick={() => setConfirmCancel(o.id)}
                            className="rounded-full px-3 py-2 text-sm text-ink/55 transition hover:text-terra"
                          >
                            Cancel order
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
