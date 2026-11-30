"use client";

import { useRef, useState } from "react";
import { Download, Loader2, Plus, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";

// Editor soal Feedback di form upload dokumen (2026-11-30) — soal dikumpulkan di client lalu ikut
// terkirim (JSON) bersama upload; Feedback-nya dibuat server dalam transaksi yang sama dengan file.
export type FeedbackDraftQuestion = { type: "ESSAY" | "MULTIPLE_CHOICE"; questionText: string; options: string[] };

const inputCls = "w-full border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 bg-white transition-colors";

export function FeedbackDraftEditor({ value, onChange, onError }: {
  value: FeedbackDraftQuestion[]; onChange: (q: FeedbackDraftQuestion[]) => void; onError: (m: string) => void;
}) {
  const importRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [type, setType] = useState<"ESSAY" | "MULTIPLE_CHOICE">("ESSAY");
  const [text, setText] = useState("");
  const [options, setOptions] = useState("");

  const add = () => {
    if (!text.trim()) { onError("Pertanyaan wajib diisi"); return; }
    const opts = type === "MULTIPLE_CHOICE" ? options.split("\n").map((o) => o.trim()).filter(Boolean) : [];
    if (type === "MULTIPLE_CHOICE" && opts.length < 2) { onError("Minimal 2 opsi (satu opsi per baris)"); return; }
    onChange([...value, { type, questionText: text.trim(), options: opts }]);
    setText(""); setOptions("");
  };

  const importExcel = async (file: File) => {
    setImporting(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/edoc/feedback/parse", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) { onError(json.message || "Gagal membaca file Excel"); return; }
      onChange([...value, ...(json.questions as FeedbackDraftQuestion[])]);
    } finally { setImporting(false); if (importRef.current) importRef.current.value = ""; }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <a href="/api/edoc/feedback/template">
          <Button type="button" variant="outline" size="sm" className="flex items-center gap-2"><Download className="w-3.5 h-3.5" /> Download Template</Button>
        </a>
        <input ref={importRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importExcel(f); }} />
        <Button type="button" variant="outline" size="sm" disabled={importing} onClick={() => importRef.current?.click()} className="flex items-center gap-2">
          {importing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />} Import Excel
        </Button>
      </div>

      {value.length > 0 && (
        <div className="space-y-1.5">
          {value.map((q, i) => (
            <div key={i} className="flex items-start gap-2 px-3 py-2 bg-slate-50 rounded-lg text-sm">
              <div className="flex-1 min-w-0">
                <p className="font-medium text-slate-700">{i + 1}. {q.questionText} <span className="text-xs text-slate-400 font-normal">({q.type === "ESSAY" ? "Essay" : "Pilihan Ganda"})</span></p>
                {q.options.length > 0 && <p className="text-xs text-slate-400 mt-0.5">{q.options.join(" · ")}</p>}
              </div>
              <button type="button" title="Hapus soal" onClick={() => onChange(value.filter((_, j) => j !== i))} className="text-slate-400 hover:text-red-600"><Trash2 className="w-4 h-4" /></button>
            </div>
          ))}
        </div>
      )}

      <div className="pt-2 border-t border-slate-100 space-y-2">
        <p className="text-xs font-medium text-slate-500">Tambah Soal Manual</p>
        <div className="flex gap-2">
          {(["ESSAY", "MULTIPLE_CHOICE"] as const).map((t) => (
            <button key={t} type="button" onClick={() => setType(t)} className={`px-3 py-1 rounded-lg text-xs font-medium border transition-colors ${type === t ? "bg-amber-50 border-amber-300 text-amber-700" : "border-slate-200 text-slate-500"}`}>
              {t === "ESSAY" ? "Essay" : "Pilihan Ganda"}
            </button>
          ))}
        </div>
        <input className={inputCls} placeholder="Teks pertanyaan" value={text} onChange={(e) => setText(e.target.value)} />
        {type === "MULTIPLE_CHOICE" && <textarea className={inputCls} rows={3} placeholder="Satu opsi per baris" value={options} onChange={(e) => setOptions(e.target.value)} />}
        <Button type="button" onClick={add} variant="outline" size="sm" className="flex items-center gap-2"><Plus className="w-4 h-4" /> Tambah Soal</Button>
      </div>
    </div>
  );
}
