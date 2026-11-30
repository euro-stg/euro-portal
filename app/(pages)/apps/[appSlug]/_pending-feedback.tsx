"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { FileQuestion } from "lucide-react";

// Feedback SOP wajib yang belum diisi (2026-11-30) — lihat app/lib/edoc-feedback.ts.
export type PendingFeedbackItem = { fileId: string; title: string; documentNumber: string | null };

export function PendingFeedbackList({ appSlug, items, blocked = false }: { appSlug: string; items: PendingFeedbackItem[]; blocked?: boolean }) {
  return (
    <div className="px-4 py-3 bg-amber-50 border border-amber-200 rounded-lg text-sm">
      <p className="flex items-center gap-2 font-medium text-amber-800">
        <FileQuestion className="w-4 h-4 shrink-0" />
        {blocked ? "Dokumen SOP ini belum bisa dibuka — " : ""}Anda belum mengisi Feedback wajib SOP. SOP lain tidak bisa dibuka sampai Feedback berikut diisi:
      </p>
      <ul className="mt-2 ml-6 list-disc space-y-0.5">
        {items.map((p) => (
          <li key={p.fileId}>
            <Link href={`/apps/${appSlug}/edoc-file/${p.fileId}`} className="text-blue-600 hover:underline">
              {p.documentNumber ? `${p.documentNumber} — ` : ""}{p.title}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function PendingFeedbackBanner({ appSlug }: { appSlug: string }) {
  const [items, setItems] = useState<PendingFeedbackItem[]>([]);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/edoc/feedback/pending", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (!cancelled && j?.data) setItems(j.data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  if (items.length === 0) return null;
  return <div className="mb-4"><PendingFeedbackList appSlug={appSlug} items={items} /></div>;
}
