import { useCallback, useEffect, useState } from "react";
import { Check, Download, Upload } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { importPlants, type ImportRow } from "@/lib/inventory.functions";
import { formatINR } from "@/lib/format";

type Row = ImportRow;

interface StockRow {
  id: string;
  name: string;
  category: string;
  price: number;
  stock: number;
  active: boolean;
}

function parseCsv(text: string): Row[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) throw new Error("The CSV needs a header row and at least one plant row.");

  const cells: string[][] = lines.map((line) => {
    const out: string[] = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQuotes = !inQuotes;
      } else if (ch === "," && !inQuotes) {
        out.push(cur.trim());
        cur = "";
      } else cur += ch;
    }
    out.push(cur.trim());
    return out;
  });

  const header = (cells[0] ?? []).map((h) =>
    h
      .replace(/^\uFEFF/, "")
      .toLowerCase()
      .replace(/\s+/g, "_"),
  );
  for (const col of ["name", "price", "category", "stock"]) {
    if (!header.includes(col)) throw new Error(`Missing required column: ${col}`);
  }
  const idx = (col: string) => header.indexOf(col);

  return cells.slice(1).map((row) => ({
    name: row[idx("name")] ?? "",
    tagline: row[idx("tagline")] ?? "",
    price: Number(row[idx("price")]),
    tag: row[idx("tag")] ?? "",
    category: row[idx("category")] ?? "",
    stock: Number(row[idx("stock")]),
    image_url: row[idx("image_url")] ?? "",
  }));
}

/** Roots' own greenhouse stock: CSV import plus quick price, stock and visibility edits. */
export function InventoryPanel() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [stock, setStock] = useState<StockRow[]>([]);
  const [edits, setEdits] = useState<Record<string, { price: string; stock: string }>>({});
  const [message, setMessage] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState("");

  const refresh = useCallback(async () => {
    const { data, error } = await supabase
      .from("plants")
      .select("id, name, category, price, stock, active")
      .is("vendor_id", null)
      .order("name");
    if (error) return setMessage({ kind: "err", text: error.message });
    setStock((data ?? []).map((r) => ({ ...r, price: Number(r.price) })));
    setEdits({});
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const downloadTemplate = () => {
    const csv = [
      "name,tagline,price,tag,category,stock,image_url",
      'Snake Plant,"Upright, architectural",449,Low light,Foliage,10,https://…',
      'Peace Lily,"Flowering classic",599,Low light,Flowering,7,',
      'Bougainvillea,"Sun-loving terrace colour",399,Full sun,Terrace,12,https://…',
    ].join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "roots-plant-import-template.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const onFile = async (file: File | undefined) => {
    setMessage(null);
    if (!file) return;
    setFileName(file.name);
    try {
      setRows(parseCsv(await file.text()));
    } catch (e) {
      setRows(null);
      setMessage({
        kind: "err",
        text: e instanceof Error ? e.message : "Could not read that file.",
      });
    }
  };

  const runImport = async () => {
    if (!rows?.length) return;
    setBusy("import");
    setMessage(null);
    try {
      const res = await importPlants({ data: { rows } });
      setMessage({
        kind: "ok",
        text: `Imported ${res.imported} plant${res.imported === 1 ? "" : "s"}.`,
      });
      setRows(null);
      setFileName("");
      await refresh();
    } catch (e) {
      setMessage({ kind: "err", text: e instanceof Error ? e.message : "Import failed." });
    } finally {
      setBusy("");
    }
  };

  const save = async (row: StockRow) => {
    const edit = edits[row.id];
    if (!edit) return;
    const price = Number(edit.price);
    const qty = Number(edit.stock);
    if (!Number.isInteger(price) || price < 1) {
      return setMessage({ kind: "err", text: `${row.name}: enter a whole rupee price.` });
    }
    if (!Number.isInteger(qty) || qty < 0) {
      return setMessage({ kind: "err", text: `${row.name}: stock must be 0 or more.` });
    }
    setBusy(row.id);
    const { error } = await supabase.from("plants").update({ price, stock: qty }).eq("id", row.id);
    setBusy("");
    if (error) return setMessage({ kind: "err", text: error.message });
    setMessage({ kind: "ok", text: `Saved ${row.name}.` });
    await refresh();
  };

  const toggleActive = async (row: StockRow) => {
    setBusy(row.id);
    const { error } = await supabase
      .from("plants")
      .update({ active: !row.active })
      .eq("id", row.id);
    setBusy("");
    if (error) return setMessage({ kind: "err", text: error.message });
    await refresh();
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
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-semibold tracking-tight">Roots' stock</h2>
            <p className="text-sm text-ink/55">
              Delivered to every area. Edit price or stock and press Save; hide a plant to take it
              out of the shop.
            </p>
          </div>
        </div>
        {stock.length === 0 ? (
          <p className="mt-4 text-sm text-ink/55">No plants yet — import a CSV below.</p>
        ) : (
          <div className="mt-4 overflow-x-auto rounded-2xl border border-ink/5">
            <table className="w-full min-w-[560px] text-left text-sm">
              <thead className="bg-sagelight/60 text-xs uppercase tracking-wider text-ink/50">
                <tr>
                  <th className="px-4 py-2 font-medium">Plant</th>
                  <th className="px-4 py-2 font-medium">Price (₹)</th>
                  <th className="px-4 py-2 font-medium">Stock</th>
                  <th className="px-4 py-2 font-medium">In shop</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {stock.map((row) => {
                  const edit = edits[row.id] ?? {
                    price: String(row.price),
                    stock: String(row.stock),
                  };
                  const dirty =
                    edit.price !== String(row.price) || edit.stock !== String(row.stock);
                  const setEdit = (patch: Partial<typeof edit>) =>
                    setEdits((e) => ({ ...e, [row.id]: { ...edit, ...patch } }));
                  return (
                    <tr key={row.id} className="border-t border-ink/5">
                      <td className="px-4 py-2">
                        <p className="font-medium">{row.name}</p>
                        <p className="text-xs text-ink/50">
                          {row.category}
                          {row.stock === 0 && <span className="text-terra"> · sold out</span>}
                        </p>
                      </td>
                      <td className="px-4 py-2">
                        <input
                          value={edit.price}
                          onChange={(e) => setEdit({ price: e.target.value.replace(/\D/g, "") })}
                          inputMode="numeric"
                          aria-label={`${row.name} price`}
                          className="w-24 rounded-lg border border-ink/10 bg-surface/70 px-2 py-1.5 outline-none focus:border-sage"
                        />
                      </td>
                      <td className="px-4 py-2">
                        <input
                          value={edit.stock}
                          onChange={(e) => setEdit({ stock: e.target.value.replace(/\D/g, "") })}
                          inputMode="numeric"
                          aria-label={`${row.name} stock`}
                          className="w-20 rounded-lg border border-ink/10 bg-surface/70 px-2 py-1.5 outline-none focus:border-sage"
                        />
                      </td>
                      <td className="px-4 py-2">
                        <button
                          onClick={() => toggleActive(row)}
                          disabled={busy === row.id}
                          role="switch"
                          aria-checked={row.active}
                          aria-label={`${row.name} shown in shop`}
                          className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                            row.active ? "bg-sage/15 text-sage" : "bg-ink/5 text-ink/50"
                          }`}
                        >
                          {row.active ? "Shown" : "Hidden"}
                        </button>
                      </td>
                      <td className="px-4 py-2 text-right">
                        {dirty && (
                          <button
                            onClick={() => save(row)}
                            disabled={busy === row.id}
                            className="rounded-full bg-ink px-3 py-1.5 text-xs font-medium text-cream transition hover:bg-ink/90 disabled:opacity-50"
                          >
                            Save
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-3xl border border-ink/5 bg-surface/60 p-6 backdrop-blur-xl">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-semibold tracking-tight">
              Import from a CSV
            </h2>
            <p className="mt-1 max-w-[60ch] text-sm leading-relaxed text-ink/60">
              Columns:{" "}
              <code className="font-mono text-xs">
                name, tagline, price, tag, category, stock, image_url
              </code>
              . Prices in rupees. Re-importing a name updates its price and stock instead of
              duplicating it.
            </p>
          </div>
          <button
            onClick={downloadTemplate}
            className="flex items-center gap-1.5 rounded-full border border-ink/10 bg-surface/60 px-3.5 py-2 text-sm font-medium transition hover:border-ink/30"
          >
            <Download className="size-4" />
            CSV template
          </button>
        </div>

        <label className="mt-5 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-ink/20 bg-sagelight/40 px-6 py-8 text-center transition hover:border-ink/40">
          <Upload className="size-5 text-ink/50" />
          <span className="text-sm font-medium">{fileName || "Choose a CSV file"}</span>
          <span className="text-xs text-ink/50">
            {rows
              ? `${rows.length} plants ready to import`
              : "Saved from Excel or Google Sheets as CSV"}
          </span>
          <input
            type="file"
            accept=".csv,text/csv"
            className="hidden"
            onChange={(e) => onFile(e.target.files?.[0])}
          />
        </label>

        {rows && rows.length > 0 && (
          <div className="mt-4 max-h-56 overflow-y-auto rounded-2xl border border-ink/5">
            <table className="w-full text-left text-sm">
              <thead className="bg-sagelight/60 text-xs uppercase tracking-wider text-ink/50">
                <tr>
                  <th className="px-4 py-2 font-medium">Name</th>
                  <th className="px-4 py-2 font-medium">Category</th>
                  <th className="px-4 py-2 font-medium">Price</th>
                  <th className="px-4 py-2 font-medium">Stock</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className="border-t border-ink/5">
                    <td className="px-4 py-2">
                      {r.name || <span className="text-terra">missing</span>}
                    </td>
                    <td className="px-4 py-2 text-ink/60">
                      {r.category || <span className="text-terra">missing</span>}
                    </td>
                    <td className="px-4 py-2">
                      {Number.isFinite(r.price) ? (
                        formatINR(r.price)
                      ) : (
                        <span className="text-terra">?</span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-ink/60">
                      {Number.isFinite(r.stock) ? r.stock : <span className="text-terra">?</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <button
          onClick={runImport}
          disabled={!rows || busy === "import"}
          className="mt-4 flex items-center gap-2 rounded-full bg-ink px-5 py-2.5 text-sm font-medium text-cream transition hover:bg-ink/90 disabled:opacity-40"
        >
          <Check className="size-4" />
          {busy === "import" ? "Importing…" : `Import ${rows?.length ?? 0} plants`}
        </button>
      </section>
    </div>
  );
}
