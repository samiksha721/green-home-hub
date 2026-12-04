import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ShieldCheck, UserPlus, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { STAFF_ROLES, roleLabel, type StaffRole } from "@/lib/staff";

type StaffMember = Database["public"]["Functions"]["staff_list"]["Returns"][number];
type Invite = Database["public"]["Functions"]["staff_invites_list"]["Returns"][number];

interface LogEntry {
  id: number;
  actor_email: string | null;
  action: string;
  target_email: string;
  role: string;
  created_at: string;
}

const ACTION_TEXT: Record<string, string> = {
  granted: "gave",
  revoked: "removed",
  invited: "invited",
  invite_cancelled: "cancelled the invite for",
  invite_accepted: "accepted the invite as",
  claimed: "claimed the shop as",
};

const date = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("en-IN", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "Never";

/** Admin-only: who can use the admin area, and what they can do there. */
export function AccessPanel({ myUserId, onChanged }: { myUserId: string; onChanged: () => void }) {
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<StaffRole>("order_manager");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [s, i, l] = await Promise.all([
      supabase.rpc("staff_list"),
      supabase.rpc("staff_invites_list"),
      supabase
        .from("access_log")
        .select("id, actor_email, action, target_email, role, created_at")
        .order("id", { ascending: false })
        .limit(50),
    ]);
    const err = s.error ?? i.error ?? l.error;
    if (err) setMessage({ kind: "err", text: err.message });
    setStaff(s.data ?? []);
    setInvites(i.data ?? []);
    setLog(l.data ?? []);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const done = async (text: string) => {
    setMessage({ kind: "ok", text });
    await refresh();
    onChanged();
  };

  const give = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return setMessage({ kind: "err", text: "Enter the person's email address." });
    }
    setBusy("give");
    const { data, error } = await supabase.rpc("grant_access", {
      p_email: email.trim(),
      p_role: role,
    });
    setBusy("");
    if (error) return setMessage({ kind: "err", text: error.message });
    const who = email.trim().toLowerCase();
    setEmail("");
    await done(
      data === "granted"
        ? `${who} now has ${roleLabel(role)} access.`
        : data === "invited"
          ? `${who} doesn't have a Roots account yet. They'll get ${roleLabel(role)} access as soon as they sign up or sign in with that email.`
          : `${who} already has ${roleLabel(role)} access.`,
    );
  };

  const toggle = async (member: StaffMember, r: StaffRole) => {
    setMessage(null);
    const has = member.roles.includes(r);
    const key = `${member.user_id}:${r}`;
    if (has && member.user_id === myUserId && r === "admin" && confirmRemove !== key) {
      return setConfirmRemove(key);
    }
    setConfirmRemove(null);
    setBusy(key);
    const { error } = has
      ? await supabase.rpc("revoke_access", { p_user_id: member.user_id, p_role: r })
      : await supabase.rpc("grant_access", { p_email: member.email, p_role: r });
    setBusy("");
    if (error) return setMessage({ kind: "err", text: error.message });
    await done(
      `${has ? "Removed" : "Gave"} ${roleLabel(r)} ${has ? "from" : "to"} ${member.email}.`,
    );
  };

  const cancelInvite = async (inv: Invite) => {
    setBusy(`inv:${inv.email}:${inv.role}`);
    const { error } = await supabase.rpc("cancel_invite", { p_email: inv.email, p_role: inv.role });
    setBusy("");
    if (error) return setMessage({ kind: "err", text: error.message });
    await done(`Cancelled the ${roleLabel(inv.role)} invite for ${inv.email}.`);
  };

  return (
    <div className="space-y-6">
      {message && (
        <p
          role="status"
          className={`rounded-xl px-3 py-2 text-sm ${message.kind === "ok" ? "bg-sage/10 text-sage" : "bg-terra/10 text-terra"}`}
        >
          {message.text}
        </p>
      )}

      <section className="rounded-3xl border border-ink/5 bg-surface/60 p-6 backdrop-blur-xl">
        <h2 className="flex items-center gap-2 font-display text-2xl font-semibold tracking-tight">
          <UserPlus className="size-5 text-sage" /> Give someone access
        </h2>
        <p className="mt-1 text-sm text-ink/55">
          Use the email they sign in to Roots with. If they don't have an account yet, access starts
          the first time they sign in with that email.
        </p>
        <form onSubmit={give} noValidate className="mt-4 flex flex-wrap items-center gap-2">
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@example.com"
            aria-label="Email"
            className="min-w-[220px] flex-1 rounded-full border border-ink/10 bg-surface/70 px-4 py-2.5 text-sm outline-none focus:border-sage"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as StaffRole)}
            aria-label="Role"
            className="rounded-full border border-ink/10 bg-surface/70 px-3 py-2.5 text-sm outline-none focus:border-sage"
          >
            {STAFF_ROLES.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={busy === "give"}
            className="rounded-full bg-ink px-5 py-2.5 text-sm font-medium text-cream transition hover:bg-ink/90 disabled:opacity-50"
          >
            {busy === "give" ? "Saving…" : "Give access"}
          </button>
        </form>
        <dl className="mt-5 grid gap-3 sm:grid-cols-3">
          {STAFF_ROLES.map((r) => (
            <div key={r.id} className="rounded-2xl bg-sagelight/40 p-3">
              <dt className="text-sm font-semibold">{r.label}</dt>
              <dd className="mt-0.5 text-xs leading-relaxed text-ink/60">{r.description}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section className="rounded-3xl border border-ink/5 bg-surface/60 p-6 backdrop-blur-xl">
        <h2 className="flex items-center gap-2 font-display text-2xl font-semibold tracking-tight">
          <ShieldCheck className="size-5 text-sage" /> Staff
        </h2>
        <p className="mt-1 text-sm text-ink/55">
          Switch a role on or off. Roots always keeps at least one admin.
        </p>
        <div className="mt-4 overflow-x-auto rounded-2xl border border-ink/5">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="bg-sagelight/60 text-xs uppercase tracking-wider text-ink/50">
              <tr>
                <th className="px-4 py-2 font-medium">Person</th>
                {STAFF_ROLES.map((r) => (
                  <th key={r.id} className="px-4 py-2 text-center font-medium">
                    {r.label}
                  </th>
                ))}
                <th className="px-4 py-2 font-medium">Last signed in</th>
              </tr>
            </thead>
            <tbody>
              {staff.map((m) => (
                <tr key={m.user_id} className="border-t border-ink/5 align-top">
                  <td className="px-4 py-3">
                    <p className="font-medium">
                      {m.full_name || m.email.split("@")[0]}
                      {m.user_id === myUserId && (
                        <span className="ml-1 text-xs font-normal text-ink/45">(you)</span>
                      )}
                    </p>
                    <p className="text-xs text-ink/50">{m.email}</p>
                  </td>
                  {STAFF_ROLES.map((r) => {
                    const on = m.roles.includes(r.id);
                    const key = `${m.user_id}:${r.id}`;
                    return (
                      <td key={r.id} className="px-4 py-3 text-center">
                        <button
                          role="switch"
                          aria-checked={on}
                          aria-label={`${r.label} for ${m.email}`}
                          disabled={busy === key}
                          onClick={() => toggle(m, r.id)}
                          className={`relative inline-flex h-6 w-11 items-center rounded-full transition disabled:opacity-50 ${on ? "bg-sage" : "bg-ink/15"}`}
                        >
                          <span
                            className={`inline-block size-5 rounded-full bg-cream shadow transition ${on ? "translate-x-5" : "translate-x-0.5"}`}
                          />
                        </button>
                        {confirmRemove === key && (
                          <p className="mt-1.5 text-xs text-terra">
                            Remove your own admin access? Tap again to confirm.
                          </p>
                        )}
                      </td>
                    );
                  })}
                  <td className="px-4 py-3 text-xs text-ink/55">{date(m.last_sign_in_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {invites.length > 0 && (
          <>
            <h3 className="mt-6 text-sm font-semibold">Waiting for sign-up</h3>
            <ul className="mt-2 divide-y divide-ink/5 rounded-2xl border border-ink/5">
              {invites.map((inv) => (
                <li
                  key={`${inv.email}:${inv.role}`}
                  className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm"
                >
                  <span>
                    <span className="font-medium">{inv.email}</span>
                    <span className="text-ink/55">
                      {" "}
                      · {roleLabel(inv.role)} · invited {date(inv.created_at)}
                    </span>
                  </span>
                  <button
                    onClick={() => cancelInvite(inv)}
                    disabled={busy === `inv:${inv.email}:${inv.role}`}
                    className="flex items-center gap-1 rounded-full px-2.5 py-1 text-xs text-ink/55 transition hover:text-terra"
                  >
                    <X className="size-3.5" /> Cancel invite
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="rounded-3xl border border-ink/5 bg-surface/60 p-6 backdrop-blur-xl">
        <h2 className="font-display text-2xl font-semibold tracking-tight">Access history</h2>
        <p className="mt-1 text-sm text-ink/55">The last 50 changes to who can do what.</p>
        {log.length === 0 ? (
          <p className="mt-4 text-sm text-ink/50">No changes yet.</p>
        ) : (
          <ul className="mt-4 space-y-1.5 text-sm">
            {log.map((e) => (
              <li key={e.id} className="flex flex-wrap gap-x-2">
                <span className="text-ink/45">{date(e.created_at)}</span>
                <span>
                  {e.action === "invite_accepted" ? (
                    <>
                      <strong>{e.target_email}</strong> {ACTION_TEXT[e.action]} {roleLabel(e.role)}
                    </>
                  ) : e.action === "claimed" ? (
                    <>
                      <strong>{e.target_email}</strong> {ACTION_TEXT[e.action]} {roleLabel(e.role)}
                    </>
                  ) : (
                    <>
                      <strong>{e.actor_email ?? "Someone"}</strong>{" "}
                      {ACTION_TEXT[e.action] ?? e.action}{" "}
                      {e.action === "granted" || e.action === "revoked" ? (
                        <>
                          {roleLabel(e.role)} {e.action === "granted" ? "to" : "from"}{" "}
                          <strong>{e.target_email}</strong>
                        </>
                      ) : (
                        <>
                          <strong>{e.target_email}</strong> as {roleLabel(e.role)}
                        </>
                      )}
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
