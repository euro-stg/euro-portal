"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Hash, Pencil, Check, X } from "lucide-react";

type Counter = { id: string; scope: string; key: string; seq: number; updatedAt: string };
type YearlyCategory = { id: string; code: string };
type BackfillResult = { scanned: number; matched: number; matchedLoose?: number; unmatched: number; unmatchedSamples: string[]; byCategory?: Record<string, { scanned: number; matched: number; unmatched: number }>; dryRun: boolean };

export function CounterManager({ onError, onSuccess }: { onError: (m: string) => void; onSuccess: (m: string) => void }) {
  const [counters, setCounters] = useState<Counter[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [yearlyCategories, setYearlyCategories] = useState<YearlyCategory[]>([]);
  const [startCat, setStartCat] = useState("");
  const [startYear, setStartYear] = useState(String(new Date().getFullYear()));
  const [startNumber, setStartNumber] = useState("");
  const [savingStart, setSavingStart] = useState(false);
  const [backfill, setBackfill] = useState<BackfillResult | null>(null);
  const [backfilling, setBackfilling] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/edoc/counter");
      const json = await res.json();
      setCounters(res.ok ? (json.data ?? []) : []);
      setYearlyCategories(res.ok ? (json.yearlyCategories ?? []) : []);
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // Label counter tahunan: key "<categoryId>:<tahun>" → "IM · 2026".
  const labelOf = (c: Counter) => {
    const m = /^(.+):(\d{4})$/.exec(c.key);
    const cat = m && c.scope === "PER_CATEGORY" ? yearlyCategories.find((y) => y.id === m[1]) : undefined;
    return cat && m ? `${cat.code} · tahun ${m[2]}` : null;
  };

  const saveStart = async () => {
    const categoryId = startCat || yearlyCategories[0]?.id;
    const year = Number(startYear), num = Number(startNumber);
    if (!categoryId) { onError("Pilih kategori"); return; }
    if (!Number.isInteger(year) || year < 2000 || year > 2100) { onError("Tahun tidak valid"); return; }
    if (!Number.isInteger(num) || num < 1) { onError("Nomor awal harus bilangan bulat >= 1"); return; }
    setSavingStart(true);
    try {
      const res = await fetch("/api/edoc/counter", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ categoryId, year, startNumber: num }),
      });
      const json = await res.json();
      if (!res.ok) { onError(json.message || "Gagal mengatur nomor awal"); return; }
      onSuccess(`Nomor awal tahun ${year} diatur — file berikutnya bernomor ${num}`);
      setStartNumber("");
      void load();
    } finally { setSavingStart(false); }
  };

  const runBackfill = async (dryRun: boolean) => {
    setBackfilling(true);
    try {
      const res = await fetch("/api/edoc/number-parts/backfill", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dryRun }),
      });
      const json = await res.json();
      if (!res.ok) { onError(json.message || "Gagal memproses"); return; }
      setBackfill(json.data);
      if (!dryRun) onSuccess(`${json.data.matched} file diperbarui`);
    } finally { setBackfilling(false); }
  };

  const startEdit = (c: Counter) => { setEditing(c.id); setEditValue(String(c.seq)); };

  const save = async (c: Counter) => {
    const seq = Number(editValue);
    if (!Number.isFinite(seq) || seq < 0) { onError("Nilai counter harus angka >= 0"); return; }
    const res = await fetch("/api/edoc/counter", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scope: c.scope, key: c.key, seq }),
    });
    const json = await res.json();
    if (!res.ok) { onError(json.message || "Gagal update counter"); return; }
    onSuccess("Counter berhasil dikoreksi");
    setEditing(null);
    void load();
  };

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-6">
      <div className="flex items-center gap-2 mb-1"><Hash className="w-4 h-4 text-amber-600" /><p className="text-sm font-semibold text-slate-700">Master Number</p></div>
      <p className="text-xs text-slate-400 mb-4">Nilai counter nomor urut saat ini — bisa dikoreksi langsung sesuai kondisi production.</p>

      {yearlyCategories.length > 0 && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50/60 p-3">
          <p className="text-xs font-semibold text-slate-700 mb-1">Nomor Awal per Tahun ({yearlyCategories.map((y) => y.code).join(", ")})</p>
          <p className="text-xs text-slate-500 mb-2">
            Nomor IM <b>mereset tiap tahun</b>. Isi nomor yang akan terbit <b>berikutnya</b> (mis. 998 → file berikutnya bernomor 998). Ditolak bila tahun itu sudah ada nomor sama/lebih besar.
            Tahun yang belum diatur mulai dari 1 — jangan lupa atur sebelum approve IM pertama di tahun baru.
          </p>
          <div className="flex items-center gap-2 flex-wrap">
            {yearlyCategories.length > 1 && (
              <select className="border border-slate-200 rounded-lg px-2 py-1 text-sm" value={startCat || yearlyCategories[0].id} onChange={(e) => setStartCat(e.target.value)}>
                {yearlyCategories.map((y) => <option key={y.id} value={y.id}>{y.code}</option>)}
              </select>
            )}
            <input type="number" className="w-24 border border-slate-200 rounded-lg px-2 py-1 text-sm" placeholder="Tahun" value={startYear} onChange={(e) => setStartYear(e.target.value)} />
            <input type="number" className="w-28 border border-slate-200 rounded-lg px-2 py-1 text-sm" placeholder="Nomor awal" value={startNumber} onChange={(e) => setStartNumber(e.target.value)} />
            <button onClick={saveStart} disabled={savingStart} className="px-3 py-1 text-xs rounded-lg bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50">
              {savingStart ? "Menyimpan..." : "Atur Nomor Awal"}
            </button>
          </div>
        </div>
      )}

      <div className="mb-4 rounded-lg border border-slate-200 p-3">
        <p className="text-xs font-semibold text-slate-700 mb-1">Sinkronkan tahun &amp; nomor urut file lama</p>
        <p className="text-xs text-slate-500 mb-2">Membaca tahun dan nomor urut dari Document Number file yang sudah ada (untuk filter Tahun &amp; urutan Counter di list). Nomor yang tidak cocok format dibiarkan. Cek dulu (tanpa mengubah data), baru terapkan.</p>
        <div className="flex items-center gap-2 flex-wrap">
          <button onClick={() => void runBackfill(true)} disabled={backfilling} className="px-3 py-1 text-xs rounded-lg border border-slate-300 text-slate-600 hover:bg-slate-50 disabled:opacity-50">Cek dulu</button>
          {backfill?.dryRun && backfill.matched > 0 && (
            <button onClick={() => void runBackfill(false)} disabled={backfilling} className="px-3 py-1 text-xs rounded-lg bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50">Terapkan ({backfill.matched} file)</button>
          )}
          {backfill && (
            <span className="text-xs text-slate-500">
              {backfill.dryRun ? "Hasil cek" : "Selesai"}: {backfill.scanned} file diperiksa, {backfill.matched} terbaca{backfill.matchedLoose ? ` (${backfill.matchedLoose} lewat pembacaan longgar IM)` : ""}, {backfill.unmatched} tidak cocok format
            </span>
          )}
        </div>
        {backfill?.byCategory && Object.keys(backfill.byCategory).length > 0 && (
          <div className="mt-2 text-xs text-slate-500 space-y-0.5">
            {Object.entries(backfill.byCategory).map(([code, r]) => (
              <p key={code}><span className="font-mono text-slate-600">{code}</span>: {r.scanned} diperiksa, {r.matched} terbaca, {r.unmatched} tidak cocok</p>
            ))}
            <p className="text-slate-400">Hanya kategori IM yang memakai filter Tahun &amp; urutan Counter; kategori lain boleh tidak terbaca.</p>
          </div>
        )}
        {backfill && backfill.unmatchedSamples.length > 0 && (
          <details className="mt-2 text-xs text-slate-500">
            <summary className="cursor-pointer">Contoh nomor yang tidak terbaca ({backfill.unmatchedSamples.length})</summary>
            <ul className="mt-1 font-mono space-y-0.5">{backfill.unmatchedSamples.map((n, i) => <li key={i}>{n}</li>)}</ul>
          </details>
        )}
      </div>

      {loading ? (
        <div className="flex items-center justify-center py-6 text-slate-400"><Loader2 className="w-5 h-5 animate-spin" /></div>
      ) : counters.length === 0 ? (
        <p className="text-sm text-slate-400">Belum ada counter yang tercatat (akan muncul setelah nomor pertama digenerate).</p>
      ) : (
        <div className="space-y-1.5">
          {counters.map((c) => (
            <div key={c.id} className="flex items-center justify-between px-3 py-2 bg-slate-50 rounded-lg">
              <div>
                <p className="text-sm font-mono text-slate-700">{c.scope} / {c.key}{labelOf(c) && <span className="ml-2 font-sans text-xs bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded">{labelOf(c)}</span>}</p>
                <p className="text-xs text-slate-400">Update terakhir: {new Date(c.updatedAt).toLocaleString("id-ID")}</p>
              </div>
              {editing === c.id ? (
                <div className="flex items-center gap-1.5">
                  <input type="number" className="w-20 border border-slate-200 rounded-lg px-2 py-1 text-sm" value={editValue} onChange={(e) => setEditValue(e.target.value)} />
                  <button onClick={() => save(c)} className="p-1.5 text-emerald-600 hover:bg-emerald-50 rounded transition-colors"><Check className="w-4 h-4" /></button>
                  <button onClick={() => setEditing(null)} className="p-1.5 text-slate-400 hover:bg-slate-100 rounded transition-colors"><X className="w-4 h-4" /></button>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-slate-700">{c.seq}</span>
                  <button onClick={() => startEdit(c)} className="p-1.5 text-slate-400 hover:text-amber-600 transition-colors"><Pencil className="w-3.5 h-3.5" /></button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
