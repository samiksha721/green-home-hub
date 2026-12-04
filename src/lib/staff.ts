import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";

export type StaffRole = "admin" | "order_manager" | "catalog_manager";

/** Staff roles, as shown on the Access tab. The database enforces the same rules. */
export const STAFF_ROLES: { id: StaffRole; label: string; description: string }[] = [
  {
    id: "admin",
    label: "Admin",
    description: "Everything, including adding and removing staff.",
  },
  {
    id: "order_manager",
    label: "Orders",
    description: "See every order, update its status, cancel it, export to CSV.",
  },
  {
    id: "catalog_manager",
    label: "Catalogue & vendors",
    description: "Roots' stock and prices, approving vendors and their plants.",
  },
];

export function roleLabel(role: string): string {
  return STAFF_ROLES.find((r) => r.id === role)?.label ?? role;
}

export type Permission = "orders" | "catalog" | "access";

const PERMISSIONS: Record<Permission, StaffRole[]> = {
  orders: ["admin", "order_manager"],
  catalog: ["admin", "catalog_manager"],
  access: ["admin"],
};

export function hasPermission(roles: string[], permission: Permission): boolean {
  return PERMISSIONS[permission].some((r) => roles.includes(r));
}

/** The signed-in person's staff roles (empty for shoppers). Re-read whenever the session changes. */
export function useStaffRoles(): {
  roles: string[];
  loading: boolean;
  refresh: () => Promise<void>;
  can: (permission: Permission) => boolean;
} {
  const [roles, setRoles] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    const { data: session } = await supabase.auth.getSession();
    if (!session.session) {
      setRoles([]);
      setLoading(false);
      return;
    }
    const { data } = await supabase.rpc("my_roles");
    setRoles(data ?? []);
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
    const { data: sub } = supabase.auth.onAuthStateChange(() => void refresh());
    return () => sub.subscription.unsubscribe();
  }, [refresh]);

  return { roles, loading, refresh, can: (p) => hasPermission(roles, p) };
}

/** Turns rows into a CSV file download (Excel-friendly UTF-8). */
export function downloadCsv(filename: string, header: string[], rows: (string | number)[][]) {
  const cell = (v: string | number) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = "﻿" + [header, ...rows].map((r) => r.map(cell).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
