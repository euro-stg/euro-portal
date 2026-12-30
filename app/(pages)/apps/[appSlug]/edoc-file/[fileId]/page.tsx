"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeft, FileText, Download, Upload, Loader2, CheckCircle2, XCircle, Hash, History, Clock, Trash2, Radio, Pencil, Eye, Lock,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Alert } from "@/components/ui/alert";
import { FeedbackSection } from "./_feedback-section";
import { PendingFeedbackList, type PendingFeedbackItem } from "../../_pending-feedback";
import { ImReplacementSection } from "../../_im-replacement";
import { BlastFolderPicker, type BlastFolderOption, BlastEmailCriteriaEditor, type BlastEmailCriteriaValue, InitiatorPicker, type InitiatorValue, ValidityTypePicker } from "../../_edoc-app";
import { MoveFileButton } from "./_move-file-modal";
import { PdfViewerModal } from "./_pdf-viewer";
import { MultiSelect, type MultiSelectOption } from "../../_edoc-multiselect";
import { categoryOrgLevel, orgLevelLabel, orgMatchesLevel, SINGLE_BU_MESSAGE, type CategoryNumbering, isSopCategory, SOP_VALIDITY_NOTE } from "@/lib/edoc-org-level";

type FileDetail = {
  id: string; folderId: string; title: string; description: string | null; fileUrl: string;
  requiresNumber: boolean; allowDownload: boolean; documentNumber: string | null; mocNumber: string | null; status: string;
  bulkImported: boolean; mocGeneratedBy?: string | null;
  approvalNote: string | null; approvedAt: string | null;
  rejectionNote: string | null; rejectedAt: string | null;
  businessUnitCodes: string[]; branchIds: string[]; organizationId: string | null;
  startDate: string | null; endDate: string | null; obsoleteDestinationFolderId: string | null; createdAt: string;
  validityType: string; initiatorJobPositionName: string | null;
  initiator: { id: string; name: string | null; employeeId: string } | null;
  categoryId: string; category: { id: string; code: string; name: string } | null;
  categoryTypeId: string | null; categoryType: { id: string; code: string; name: string } | null;
  uploader: { id: string; name: string | null; employeeId: string };
  approver: { id: string; name: string | null } | null;
  rejecter: { id: string; name: string | null } | null;
  folder: { id: string; name: string } | null;
  obsoleteDestination: { id: string; name: string } | null;
  revisions: { id: string; previousFileUrl: string; replacedAt: string; replacer: { name: string | null } }[];
};
type Reference = {
  branches: MultiSelectOption[]; positions: MultiSelectOption[]; businessUnits: { code: string; name: string }[];
  organizations: { id: string; name: string; code: string | null; parentOrganizationId: string | null }[];
  categories: { id: string; code: string; name: string; categoryTypes: { id: string; code: string; name: string }[]; numbering?: CategoryNumbering }[];
  branchPrefixMappings: { prefix: string; businessUnitCodes: string[] }[];
};

const inputCls = "w-full border border-slate-200 rounded-lg px-3 py-2 text-sm text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-400 bg-white transition-colors";
const labelCls = "block text-sm font-medium text-slate-700 mb-1.5";
const STATUS_LABEL: Record<string, string> = { DRAFT: "Draft", RELEASE: "Release", REJECTED: "Rejected" };
const STATUS_COLOR: Record<string, string> = { DRAFT: "bg-slate-100 text-slate-600", RELEASE: "bg-emerald-50 text-emerald-700", REJECTED: "bg-red-50 text-red-700" };

export default function EDocFileDetailPage() {
  const { appSlug, fileId } = useParams<{ appSlug: string; fileId: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  // "Back" ke folder tempat user SEBENARNYA browsing saat membuka file ini, bukan ke root
  // E Document (2026-09-22) — folder navigation di EDocApp murni state client, tidak pernah
  // masuk browser history, jadi router.back() polos selalu mendarat di root.
  //
  // Diperbaiki 2026-10-01 (bug nyata dilaporkan user): sebelumnya SELALU pakai file.folderId
  // (folder ASLI/primary file ini) — benar untuk kasus biasa, tapi SALAH kalau file ini
  // dibuka dari folder tujuan Blast (mis. file aslinya di HO, di-blast ke ESC/IM — user
  // browsing ESC/IM, buka file itu, klik Back, malah dilempar ke HO alih-alih balik ke
  // ESC/IM tempat dia tadi benar-benar berada, bikin dia harus navigasi ulang dari awal
  // buat cek file lain di folder yang sama). Sekarang pakai `fromFolderId` dari query
  // string KALAU ADA (diisi oleh pemanggil — lihat _edoc-app.tsx, dikirim saat file diklik
  // dari daftar folder biasa maupun dari hasil search, berisi folder yang SEDANG di-browse
  // saat itu, apapun jenisnya — primary atau Blast, sama-sama valid lewat breadcrumb
  // endpoint yang generic), fallback ke file.folderId kalau tidak ada (akses langsung/
  // bookmark, yang memang tidak datang dari sesi browsing folder).
  const fromFolderId = searchParams.get("fromFolderId");
  const backToFolder = (folderId: string) => {
    router.push(`/apps/${appSlug}?folderId=${fromFolderId || folderId}`);
  };

  const [file, setFile] = useState<FileDetail | null>(null);
  const [reference, setReference] = useState<Reference | null>(null);
  const [canWrite, setCanWrite] = useState(false);
  const [canDelete, setCanDelete] = useState(false);
  const [canManageBlast, setCanManageBlast] = useState(false);
  const [canEditMetadata, setCanEditMetadata] = useState(false);
  const [canMove, setCanMove] = useState(false);
  const [canDownload, setCanDownload] = useState(false);
  const [showViewer, setShowViewer] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [isDocumentApprover, setIsDocumentApprover] = useState(false);
  const [blastFolders, setBlastFolders] = useState<BlastFolderOption[]>([]);
  const [blastSaving, setBlastSaving] = useState(false);
  const [notifyCriteria, setNotifyCriteria] = useState<BlastEmailCriteriaValue>({ branchIds: [], orgIds: [], positionIds: [], businessUnitCodes: [] });
  const [notifySaving, setNotifySaving] = useState(false);
  const [loading, setLoading] = useState(true);
  // Feedback wajib SOP (2026-11-30): server menolak membuka SOP ini selagi ada Feedback SOP lain yang belum diisi.
  const [feedbackBlock, setFeedbackBlock] = useState<PendingFeedbackItem[] | null>(null);
  const [approveNote, setApproveNote] = useState("");
  const [approving, setApproving] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const [showRejectForm, setShowRejectForm] = useState(false);
  const [generatingMoc, setGeneratingMoc] = useState(false);
  const [mocManual, setMocManual] = useState(false);
  const [mocManualNumber, setMocManualNumber] = useState("");
  const [revising, setRevising] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const revisionFileRef = useRef<HTMLInputElement>(null);

  const [toast, setToast] = useState<{ variant: "success" | "error"; message: string } | null>(null);
  const toastTimer = useRef<NodeJS.Timeout | null>(null);
  const showToast = (variant: "success" | "error", message: string) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ variant, message });
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/edoc/file/${fileId}`);
      const json = await res.json();
      if (res.status === 403 && json.code === "FEEDBACK_PENDING") { setFeedbackBlock(json.pending ?? []); return; }
      if (!res.ok) { showToast("error", json.message || "File tidak ditemukan"); return; }
      setFeedbackBlock(null);
      setFile(json.data);
      setCanWrite(!!json.canWrite);
      setCanDelete(!!json.canDelete);
      setCanManageBlast(!!json.canManageBlast);
      setCanEditMetadata(!!json.canEditMetadata);
      setCanMove(!!json.canMove);
      setCanDownload(!!json.canDownload);
      setIsDocumentApprover(!!json.isDocumentApprover);
    } finally { setLoading(false); }
  }, [fileId]);

  const loadBlast = useCallback(async () => {
    const res = await fetch(`/api/edoc/file/${fileId}/blast`);
    const json = await res.json().catch(() => ({}));
    setBlastFolders(res.ok ? (json.data ?? []) : []);
  }, [fileId]);

  const loadNotifyCriteria = useCallback(async () => {
    const res = await fetch(`/api/edoc/file/${fileId}/notify`);
    const json = await res.json().catch(() => ({}));
    if (res.ok && json.data) setNotifyCriteria(json.data);
  }, [fileId]);

  useEffect(() => { void load(); void loadBlast(); void loadNotifyCriteria(); }, [load, loadBlast, loadNotifyCriteria]);
  useEffect(() => {
    fetch("/api/edoc/reference").then((r) => r.json()).then(setReference).catch(() => {});
  }, []);

  // Diffing selection lama vs baru dari BlastFolderPicker -> POST yang baru ditambah,
  // DELETE satu-satu yang dilepas (chip × di dalam picker juga lewat sini).
  const handleBlastChange = async (next: BlastFolderOption[]) => {
    const added = next.filter((f) => !blastFolders.some((b) => b.id === f.id));
    const removedIds = blastFolders.filter((f) => !next.some((n) => n.id === f.id)).map((f) => f.id);
    setBlastFolders(next);
    setBlastSaving(true);
    try {
      if (added.length > 0) {
        const res = await fetch(`/api/edoc/file/${fileId}/blast`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ folderIds: added.map((f) => f.id) }),
        });
        if (!res.ok) { const j = await res.json().catch(() => ({})); showToast("error", j.message || "Gagal menambah blast"); }
      }
      for (const fid of removedIds) {
        await fetch(`/api/edoc/file/${fileId}/blast?folderId=${fid}`, { method: "DELETE" });
      }
      if (added.length > 0 || removedIds.length > 0) showToast("success", "Blast diperbarui");
    } finally {
      setBlastSaving(false);
      void loadBlast();
    }
  };

  // Full-replace (bukan diff seperti Blast folder) — cocok karena bentuknya cuma 4 array
  // sederhana, bukan daftar entitas yang tiap barisnya perlu POST/DELETE sendiri-sendiri.
  const handleNotifyCriteriaChange = async (next: BlastEmailCriteriaValue) => {
    setNotifyCriteria(next);
    setNotifySaving(true);
    try {
      const res = await fetch(`/api/edoc/file/${fileId}/notify`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(next),
      });
      if (!res.ok) { const j = await res.json().catch(() => ({})); showToast("error", j.message || "Gagal menyimpan kriteria email blast"); }
    } finally {
      setNotifySaving(false);
    }
  };

  const handleApprove = async () => {
    setApproving(true);
    try {
      const res = await fetch(`/api/edoc/file/${fileId}/approve`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: approveNote.trim() || undefined }),
      });
      const json = await res.json();
      if (!res.ok) { showToast("error", json.message || "Gagal approve"); return; }
      showToast("success", "Dokumen berhasil di-approve");
      void load();
    } finally { setApproving(false); }
  };

  const handleReject = async () => {
    if (!rejectReason.trim()) { showToast("error", "Alasan reject wajib diisi"); return; }
    setRejecting(true);
    try {
      const res = await fetch(`/api/edoc/file/${fileId}/reject`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: rejectReason.trim() }),
      });
      const json = await res.json();
      if (!res.ok) { showToast("error", json.message || "Gagal reject"); return; }
      showToast("success", "Dokumen di-reject");
      setShowRejectForm(false); setRejectReason("");
      void load();
    } finally { setRejecting(false); }
  };

  const handleGenerateMoc = async () => {
    setGeneratingMoc(true);
    try {
      const res = await fetch(`/api/edoc/file/${fileId}/moc`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mocManual ? { manualNumber: mocManualNumber } : {}),
      });
      const json = await res.json();
      if (!res.ok) { showToast("error", json.message || "Gagal generate MOC Number"); return; }
      showToast("success", "MOC Number berhasil digenerate");
      setMocManual(false); setMocManualNumber("");
      void load();
    } finally { setGeneratingMoc(false); }
  };

  const handleDelete = async () => {
    if (!window.confirm(`Hapus file "${file?.title}"? Tindakan ini tidak bisa dibatalkan.`)) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/edoc/file/${fileId}`, { method: "DELETE" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { showToast("error", json.message || "Gagal menghapus file"); return; }
      showToast("success", "File berhasil dihapus");
      if (file) backToFolder(file.folderId); else router.back();
    } finally { setDeleting(false); }
  };

  const handleRevision = async (f: File) => {
    setRevising(true);
    try {
      const fd = new FormData();
      fd.append("file", f);
      const res = await fetch(`/api/edoc/file/${fileId}/revision`, { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) { showToast("error", json.message || "Gagal upload revisi"); return; }
      showToast("success", "Revisi berhasil diupload");
      void load();
    } finally { setRevising(false); }
  };

  if (loading) {
    return <div className="flex items-center justify-center py-20 text-slate-400"><Loader2 className="w-6 h-6 animate-spin mr-2" /> Memuat...</div>;
  }
  if (feedbackBlock) return <div className="max-w-3xl"><PendingFeedbackList appSlug={appSlug} items={feedbackBlock} blocked /></div>;
  if (!file) return null;

  return (
    <div>
      {toast && (
        <div className="fixed top-16 right-4 z-[90] min-w-72">
          <Alert variant={toast.variant} message={toast.message} />
        </div>
      )}

      <div className="flex items-center gap-3 mb-6">
        <button onClick={() => backToFolder(file.folderId)} className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 transition-colors">
          <ArrowLeft className="w-4 h-4" />
        </button>
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-red-50 flex items-center justify-center shrink-0">
            <FileText className="w-5 h-5 text-red-500" />
          </div>
          <div className="min-w-0">
            <h1 className="text-lg font-bold text-slate-800 truncate">{file.title}</h1>
            <p className="text-xs text-slate-400">{file.category ? `${file.category.code} — ${file.category.name}` : "-"}{file.categoryType ? ` · ${file.categoryType.name}` : ""}</p>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4 mb-4">
        <div className="flex items-center gap-2 flex-wrap">
          <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${STATUS_COLOR[file.status] ?? "bg-slate-100 text-slate-600"}`}>
            {STATUS_LABEL[file.status] ?? file.status}
          </span>
          {file.documentNumber && (
            <span className="inline-flex items-center gap-1 text-xs font-mono bg-slate-100 text-slate-600 px-2 py-0.5 rounded">
              <Hash className="w-3 h-3" /> {file.documentNumber}
            </span>
          )}
          {file.mocNumber && (
            <span className="inline-flex items-center gap-1 text-xs font-mono bg-blue-50 text-blue-700 px-2 py-0.5 rounded">
              MOC: {file.mocNumber}
            </span>
          )}
          {file.bulkImported && (
            <span className="text-xs px-2 py-0.5 rounded-full font-medium bg-amber-50 text-amber-700" title="Hasil Bulk Import — lengkapi datanya lewat tombol Edit">
              Bulk Import
            </span>
          )}
        </div>

        {file.description && <p className="text-sm text-slate-600">{file.description}</p>}

        <div className="flex items-center gap-4 text-xs text-slate-400 flex-wrap">
          {file.initiator && (
            <span>Inisiator: <b className="font-medium text-slate-600">{file.initiator.name ?? file.initiator.employeeId}</b>{file.initiatorJobPositionName ? ` · ${file.initiatorJobPositionName}` : ""}</span>
          )}
          <span>Masa berlaku: <b className="font-medium text-slate-600">{file.validityType === "TEMPORER" ? "Temporer" : "Tetap"}</b></span>
          <span>Diupload oleh: {file.uploader.name ?? file.uploader.employeeId}</span>
          <span>{new Date(file.createdAt).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" })}</span>
          {file.startDate && <span className="flex items-center gap-1"><Clock className="w-3 h-3" /> Berlaku dari: {new Date(file.startDate).toLocaleDateString("id-ID")}</span>}
          {file.endDate && <span className="flex items-center gap-1"><Clock className="w-3 h-3" /> s/d: {new Date(file.endDate).toLocaleDateString("id-ID")}</span>}
        </div>

        {(file.businessUnitCodes.length > 0 || file.branchIds.length > 0) && (
          <div className="flex items-start gap-4 text-xs text-slate-500 flex-wrap pt-2 border-t border-slate-100">
            {file.businessUnitCodes.length > 0 && (
              <div>
                <span className="text-slate-400">Business Unit: </span>
                {file.businessUnitCodes.map((code) => (
                  <span key={code} className="inline-block bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded mr-1 mb-1">
                    {reference?.businessUnits.find((b) => b.code === code)?.name ?? code}
                  </span>
                ))}
              </div>
            )}
            {file.branchIds.length > 0 && (
              <div>
                <span className="text-slate-400">Branch: </span>
                {file.branchIds.map((id) => (
                  <span key={id} className="inline-block bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded mr-1 mb-1">
                    {reference?.branches.find((b) => b.id === id)?.name ?? id}
                  </span>
                ))}
              </div>
            )}
          </div>
        )}

        {(canManageBlast || blastFolders.length > 0) && (
          <div className="pt-2 border-t border-slate-100">
            <p className="text-xs font-medium text-slate-500 flex items-center gap-1.5 mb-1.5">
              <Radio className="w-3.5 h-3.5" /> Blast {blastSaving && <Loader2 className="w-3 h-3 animate-spin" />}
            </p>
            {canManageBlast ? (
              <BlastFolderPicker selected={blastFolders} onChange={handleBlastChange} />
            ) : blastFolders.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {blastFolders.map((f) => (
                  <span key={f.id} title={f.path} className="text-xs bg-slate-100 text-slate-600 px-2 py-0.5 rounded-full">{f.path || f.name}</span>
                ))}
              </div>
            ) : null}
            <p className="text-xs text-slate-400 mt-1">File ini juga muncul di folder di atas (link, bukan disalin) — hilang otomatis dari semua kalau file expired/Obsolete/dihapus.</p>
          </div>
        )}

        {canManageBlast && reference && (
          <div className="pt-2 border-t border-slate-100">
            <p className="text-xs font-medium text-slate-500 mb-1.5">
              Kriteria Email Blast {notifySaving && <Loader2 className="w-3 h-3 animate-spin inline" />}
            </p>
            <BlastEmailCriteriaEditor reference={reference} value={notifyCriteria} onChange={handleNotifyCriteriaChange} />
            <p className="text-xs text-slate-400 mt-1">
              Independen dari Blast folder di atas — kalau nomor dokumen berhasil di-generate (approval normal), user yang
              cocok kriteria ini akan di-email. Kosongkan semua kalau tidak perlu ada yang di-email.
            </p>
          </div>
        )}

        <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
          <Button variant="outline" className="flex items-center gap-2" onClick={() => setShowViewer(true)}>
            <Eye className="w-4 h-4" /> Lihat PDF
          </Button>
          {canDownload ? (
            <a href={`/api/edoc/file/${fileId}/download`}>
              <Button variant="outline" className="flex items-center gap-2">
                <Download className="w-4 h-4" /> Download
              </Button>
            </a>
          ) : (
            <span className="inline-flex items-center gap-1 text-xs text-slate-400" title="File ini hanya bisa dilihat, tidak bisa di-download">
              <Lock className="w-3.5 h-3.5" /> Tidak bisa di-download
            </span>
          )}
          {canMove && (
            <MoveFileButton
              fileId={fileId} currentFolderId={file.folderId}
              onMoved={() => { showToast("success", "File berhasil dipindahkan"); void load(); }}
            />
          )}
          {canWrite && (
            <>
              <input
                ref={revisionFileRef} type="file" accept="application/pdf,.pdf" className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleRevision(f); }}
              />
              <Button variant="outline" disabled={revising} onClick={() => revisionFileRef.current?.click()} className="flex items-center gap-2">
                {revising ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                {revising ? "Mengupload..." : "Upload Revisi"}
              </Button>
            </>
          )}
          {canEditMetadata && (
            <Button variant="outline" onClick={() => setShowEditModal(true)} className="flex items-center gap-2">
              <Pencil className="w-4 h-4" /> Edit
            </Button>
          )}
          {canDelete && (
            <Button variant="outline" disabled={deleting} onClick={handleDelete} className="flex items-center gap-2 text-red-600 border-red-200 hover:bg-red-50 hover:text-red-700">
              {deleting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
              {deleting ? "Menghapus..." : "Hapus File"}
            </Button>
          )}
        </div>

        {file.revisions.length > 0 && (
          <div className="pt-2 border-t border-slate-100">
            <p className="text-xs font-medium text-slate-500 flex items-center gap-1.5 mb-1.5"><History className="w-3.5 h-3.5" /> Riwayat Revisi</p>
            <div className="space-y-1">
              {file.revisions.map((r) => (
                <p key={r.id} className="text-xs text-slate-400">
                  {new Date(r.replacedAt).toLocaleString("id-ID")} oleh {r.replacer.name ?? "-"}
                </p>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Info reject — kelihatan buat siapapun yang bisa lihat file ini (uploader wajib tahu
          alasannya, bukan cuma approver) — file REJECTED sudah digate sama seperti DRAFT
          (cuma uploader/approver/superadmin bisa buka halaman ini sama sekali). */}
      {file.status === "REJECTED" && (
        <div className="bg-red-50 border border-red-100 rounded-xl p-4 mb-4">
          <p className="text-sm font-medium text-red-700 flex items-center gap-2">
            <XCircle className="w-4 h-4" /> Ditolak oleh {file.rejecter?.name ?? "-"}
            {file.rejectedAt && <span className="font-normal text-red-500">— {new Date(file.rejectedAt).toLocaleString("id-ID")}</span>}
          </p>
          {file.rejectionNote && <p className="text-sm text-red-600 mt-1">Alasan: {file.rejectionNote}</p>}
          <p className="text-xs text-red-400 mt-2">Upload revisi untuk memperbaiki dan mengajukan ulang — status akan otomatis kembali ke Draft.</p>
        </div>
      )}

      {/* Penggantian IM (2026-11-05) — tepat di bawah kartu utama supaya "Digantikan oleh" langsung terlihat; remount saat status berubah (approve menerapkan penggantian). */}
      {file.category?.code === "IM" && (
        <ImReplacementSection key={`${file.status}-${file.startDate}`} fileId={fileId} newStartDate={file.startDate} onError={(m) => showToast("error", m)} />
      )}

      {isDocumentApprover && (
        <ApproverInfoCard file={file} reference={reference} blastFolders={blastFolders} notifyCriteria={notifyCriteria} />
      )}

      {/* Approval Document actions */}
      {isDocumentApprover && file.requiresNumber && (
        <div className="bg-white rounded-xl border border-slate-200 p-6 mb-4">
          <p className="text-sm font-semibold text-slate-700 mb-3 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-amber-600" /> Aksi Document Approver
          </p>
          {file.status === "DRAFT" ? (
            <div className="space-y-3">
              <textarea className={inputCls} rows={2} placeholder="Catatan approval (opsional)" value={approveNote} onChange={(e) => setApproveNote(e.target.value)} />
              <div className="flex items-center gap-2">
                <Button onClick={handleApprove} disabled={approving || rejecting} className="bg-amber-600 hover:bg-amber-700 text-white flex items-center gap-2">
                  {approving && <Loader2 className="w-4 h-4 animate-spin" />}
                  {approving ? "Memproses..." : "Approve & Generate Document Number"}
                </Button>
                <Button
                  variant="outline" disabled={approving || rejecting} onClick={() => setShowRejectForm((v) => !v)}
                  className="flex items-center gap-2 text-red-600 border-red-200 hover:bg-red-50 hover:text-red-700"
                >
                  <XCircle className="w-4 h-4" /> Reject
                </Button>
              </div>
              {showRejectForm && (
                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <label className="block text-sm font-medium text-slate-700">Alasan Reject <span className="text-red-500">*</span></label>
                  <textarea className={inputCls} rows={2} placeholder="Wajib diisi — jelaskan alasan reject" value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} />
                  <Button onClick={handleReject} disabled={rejecting || !rejectReason.trim()} className="bg-red-600 hover:bg-red-700 text-white flex items-center gap-2">
                    {rejecting && <Loader2 className="w-4 h-4 animate-spin" />}
                    {rejecting ? "Memproses..." : "Konfirmasi Reject"}
                  </Button>
                </div>
              )}
            </div>
          ) : file.status === "RELEASE" && file.approvalNote ? (
            <p className="text-sm text-slate-500">Catatan: {file.approvalNote}</p>
          ) : null}

          {file.status === "RELEASE" && !file.mocNumber && (
            <div className="mt-3 pt-3 border-t border-slate-100">
              <div className="flex gap-4 mb-2 text-sm">
                <label className="flex items-center gap-1.5"><input type="radio" checked={!mocManual} onChange={() => setMocManual(false)} /> Otomatis</label>
                <label className="flex items-center gap-1.5"><input type="radio" checked={mocManual} onChange={() => setMocManual(true)} /> Manual</label>
              </div>
              {mocManual && (
                <input
                  value={mocManualNumber} onChange={(e) => setMocManualNumber(e.target.value)}
                  placeholder="Ketik MOC Number sesuai format Category"
                  className="mb-2 w-full max-w-md rounded-md border border-slate-300 px-3 py-2 text-sm"
                />
              )}
              <Button onClick={handleGenerateMoc} disabled={generatingMoc || (mocManual && !mocManualNumber.trim())} variant="outline" className="flex items-center gap-2">
                {generatingMoc && <Loader2 className="w-4 h-4 animate-spin" />}
                {generatingMoc ? "Memproses..." : "Generate MOC Number"}
              </Button>
              <p className="text-xs text-slate-400 mt-1">Opsional per Category — kalau Category ini belum punya format MOC, ini akan gagal dengan pesan yang jelas.</p>
            </div>
          )}
        </div>
      )}

      <FeedbackSection fileId={fileId} uploaderId={file.uploader.id} locked={file.status === "REJECTED"} />

      {isDocumentApprover && file.status === "RELEASE" && !!file.mocNumber && !file.mocGeneratedBy && (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
          <p className="text-sm text-amber-800">MOC Number <b>{file.mocNumber}</b> sudah terisi tetapi belum tercap di PDF.</p>
          <Button onClick={handleGenerateMoc} disabled={generatingMoc} variant="outline" className="mt-2 flex items-center gap-2">
            {generatingMoc && <Loader2 className="w-4 h-4 animate-spin" />}
            {generatingMoc ? "Memproses..." : "Cap MOC Number ke PDF"}
          </Button>
          <p className="text-xs text-amber-700 mt-1">Nomor dicap di kiri bawah semua halaman dan setelah itu terkunci. Pastikan PDF belum memuat nomor MOC ini.</p>
        </div>
      )}

      {showViewer && (
        <PdfViewerModal fileId={fileId} title={file.title} canDownload={canDownload} onClose={() => setShowViewer(false)} />
      )}

      {showEditModal && reference && (
        <EditFileModal
          file={file}
          reference={reference}
          onClose={() => setShowEditModal(false)}
          onSaved={() => { setShowEditModal(false); void load(); showToast("success", "Metadata file berhasil disimpan"); }}
          onError={(m) => showToast("error", m)}
        />
      )}
    </div>
  );
}

// ===================== Edit File Metadata Modal =====================
// Dibuat terutama untuk melengkapi file hasil Bulk Import (2026-09-21, lihat "Bulk Import"
// badge di atas) yang sengaja dibuat minim data saat upload — TIDAK mengganti file PDF-nya
// sendiri (tetap lewat "Upload Revisi") atau import item promo (tetap lewat section
// "Produk/Promo Terkait" begitu Category IM + toggle promo di sini dinyalakan). Akses
// digate server-side oleh canEditFileMetadata — tombol "Edit" sendiri sudah cuma muncul
// kalau canEditMetadata true, jadi form ini tidak perlu cek ulang di client.
function branchPrefixOf(name: string): string {
  const idx = name.indexOf(" - ");
  return idx === -1 ? name.trim() : name.slice(0, idx).trim();
}

function EditFileModal({
  file, reference, onClose, onSaved, onError,
}: {
  file: FileDetail; reference: Reference;
  onClose: () => void; onSaved: () => void; onError: (m: string) => void;
}) {
  const [title, setTitle] = useState(file.title);
  const [description, setDescription] = useState(file.description ?? "");
  const [categoryId, setCategoryId] = useState(file.categoryId);
  const [categoryTypeId, setCategoryTypeId] = useState(file.categoryTypeId ?? "");
  const [businessUnitCodes, setBusinessUnitCodes] = useState<string[]>(file.businessUnitCodes);
  const [branchIds, setBranchIds] = useState<string[]>(file.branchIds);
  // Organisasi lama yang belum punya kode tidak ada di pilihan (hanya yang berkode) — mulai
  // kosong supaya user langsung diminta memilih yang valid, bukan error saat simpan.
  const [organizationId, setOrganizationId] = useState(() =>
    reference.organizations.some((o) => o.id === file.organizationId && o.code) ? file.organizationId ?? "" : "");
  const editOrgLevel = categoryOrgLevel(reference.categories.find((c) => c.id === categoryId));
  const [startDate, setStartDate] = useState(file.startDate ? file.startDate.slice(0, 10) : "");
  const [endDate, setEndDate] = useState(file.endDate ? file.endDate.slice(0, 10) : "");
  // Category SOP selalu Tetap (2026-11-12) — file SOP lama yang masih Temporer ikut jadi Tetap saat disimpan.
  const [validityType, setValidityType] = useState(isSopCategory(file.category?.code) ? "TETAP" : file.validityType);
  const [initiator, setInitiator] = useState<InitiatorValue | null>(file.initiator
    ? { id: file.initiator.id, name: file.initiator.name ?? file.initiator.employeeId, employeeId: file.initiator.employeeId, jobPositionName: file.initiatorJobPositionName ?? "" }
    : null);
  const [obsoleteDestinationFolderId, setObsoleteDestinationFolderId] = useState(file.obsoleteDestinationFolderId ?? "");
  const [obsoleteFolders, setObsoleteFolders] = useState<{ id: string; name: string }[]>([]);
  const [documentNumber, setDocumentNumber] = useState(file.documentNumber ?? "");
  const [mocNumber, setMocNumber] = useState(file.mocNumber ?? "");
  const [allowDownload, setAllowDownload] = useState(file.allowDownload);
  const [saving, setSaving] = useState(false);
  // Nomor yang sudah tercap di PDF (approval / generate MOC) dikunci — lihat PATCH /api/edoc/file/[id].
  const docNumberLocked = !file.bulkImported && !!file.approver && !!file.documentNumber;
  const mocNumberLocked = !file.bulkImported && !!file.mocGeneratedBy && !!file.mocNumber;

  const selectedCategory = reference.categories.find((c) => c.id === categoryId);

  // Nomor per Business Unit (2026-11-12): BU wajib tepat 1 — memilih BU lain menggantikan yang lama.
  const singleBu = !!selectedCategory?.numbering?.singleBusinessUnit;
  // Category SOP (2026-11-12): Masa Berlaku Tetap, Start Date tidak bisa diubah lewat Edit.
  const isSop = isSopCategory(selectedCategory?.code);
  const onBuChange = (codes: string[]) => {
    if (singleBu && codes.length > 1) {
      const added = codes.filter((c) => !businessUnitCodes.includes(c));
      codes = added.length > 0 ? added.slice(-1) : codes.slice(0, 1);
    }
    handleBusinessUnitCodesChange(codes);
  };

  // Sama persis logic auto-link BU<->Branch di UploadFileModal (_edoc-app.tsx) — lihat
  // komentar di sana untuk penjelasan lengkap trade-off-nya.
  const handleBusinessUnitCodesChange = (newCodes: string[]) => {
    const addedCodes = newCodes.filter((c) => !businessUnitCodes.includes(c));
    const removedCodes = businessUnitCodes.filter((c) => !newCodes.includes(c));
    setBusinessUnitCodes(newCodes);
    if (addedCodes.length === 0 && removedCodes.length === 0) return;

    const prefixesFor = (codes: string[]) =>
      reference.branchPrefixMappings.filter((m) => m.businessUnitCodes.some((c) => codes.includes(c))).map((m) => m.prefix);
    const branchIdsForPrefixes = (prefixes: string[]) =>
      reference.branches.filter((b) => prefixes.includes(branchPrefixOf(b.name))).map((b) => b.id);

    const stillRelevantPrefixes = new Set(prefixesFor(newCodes));

    setBranchIds((prev) => {
      let next = prev;
      if (addedCodes.length > 0) {
        const toAdd = branchIdsForPrefixes(prefixesFor(addedCodes));
        next = Array.from(new Set([...next, ...toAdd]));
      }
      if (removedCodes.length > 0) {
        const removedPrefixes = prefixesFor(removedCodes).filter((p) => !stillRelevantPrefixes.has(p));
        const toRemove = new Set(branchIdsForPrefixes(removedPrefixes));
        next = next.filter((id) => !toRemove.has(id));
      }
      return next;
    });
  };

  useEffect(() => {
    fetch(`/api/edoc/folder/obsolete-destinations?parentFolderId=${file.folderId}`)
      .then((r) => r.json())
      .then((j) => setObsoleteFolders(j.data ?? []))
      .catch(() => {});
  }, [file.folderId]);

  const submit = async () => {
    if (!title.trim()) { onError("Title tidak boleh kosong"); return; }
    if (!organizationId) { onError("Organisasi/Departemen wajib dipilih"); return; }
    // Sama dengan server: hanya dicek kalau BU / kategori diubah (file lama tetap bisa diedit).
    const buChanged = [...businessUnitCodes].sort().join() !== [...file.businessUnitCodes].sort().join();
    if (singleBu && (buChanged || categoryId !== file.categoryId) && businessUnitCodes.length !== 1) { onError(SINGLE_BU_MESSAGE); return; }
    if (!initiator) { onError("Inisiator wajib dipilih"); return; }
    if (validityType === "TEMPORER" && !endDate) { onError("End Date wajib diisi untuk dokumen Temporer"); return; }
    if (validityType === "TEMPORER" && endDate && !obsoleteDestinationFolderId) { onError("Pilih folder tujuan Obsolete jika mengisi end date"); return; }

    setSaving(true);
    try {
      const res = await fetch(`/api/edoc/file/${file.id}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: title.trim(),
          description: description.trim(),
          categoryId,
          categoryTypeId: categoryTypeId || null,
          businessUnitCodes,
          branchIds,
          organizationId: organizationId || null,
          startDate: startDate || null,
          validityType,
          endDate: validityType === "TEMPORER" ? endDate || null : null,
          obsoleteDestinationFolderId: validityType === "TEMPORER" ? obsoleteDestinationFolderId || null : null,
          initiatorId: initiator?.id,
          initiatorJobPositionName: initiator?.jobPositionName ?? "",
          documentNumber: documentNumber.trim(),
          mocNumber: mocNumber.trim(),
          allowDownload,
        }),
      });
      const json = await res.json();
      if (!res.ok) { onError(json.message || "Gagal menyimpan"); return; }
      onSaved();
    } finally { setSaving(false); }
  };

  return (
    <Modal open title="Edit Metadata File" onClose={onClose} boxClassName="max-w-2xl">
      <div className="space-y-4">
        <div>
          <label className={labelCls}>Title <span className="text-red-500">*</span></label>
          <input className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div>
          <label className={labelCls}>Description</label>
          <textarea className={inputCls} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={labelCls}>Category</label>
            <select className={inputCls} value={categoryId} onChange={(e) => {
              setCategoryId(e.target.value); setCategoryTypeId("");
              // Organisasi yang tidak sesuai level kategori baru dikosongkan (2026-11-04).
              const lvl = categoryOrgLevel(reference.categories.find((c) => c.id === e.target.value));
              const cur = reference.organizations.find((o) => o.id === organizationId);
              if (cur && !orgMatchesLevel(cur, lvl)) setOrganizationId("");
              if (isSopCategory(reference.categories.find((c) => c.id === e.target.value)?.code)) {
                setValidityType("TETAP"); setEndDate(""); setObsoleteDestinationFolderId("");
              }
            }}>
              {reference.categories.map((c) => <option key={c.id} value={c.id}>{c.code} — {c.name}</option>)}
            </select>
          </div>
          <div>
            <label className={labelCls}>Category Type</label>
            <select className={inputCls} value={categoryTypeId} onChange={(e) => setCategoryTypeId(e.target.value)} disabled={!selectedCategory?.categoryTypes.length}>
              <option value="">-</option>
              {selectedCategory?.categoryTypes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <MultiSelect
            label={singleBu ? "Business Unit (pilih 1)" : "Business Unit"} options={reference.businessUnits.map((b) => ({ id: b.code, name: b.name }))}
            selected={businessUnitCodes} onChange={onBuChange}
          />
          <MultiSelect label="Branch" options={reference.branches} selected={branchIds} onChange={setBranchIds} />
        </div>

        <div>
          <label className={labelCls}>
            Organisasi/Departemen <span className="text-red-500">*</span>
            {editOrgLevel && <span className="ml-1 text-xs font-normal text-slate-400">(Category ini: {orgLevelLabel(editOrgLevel)} saja)</span>}
          </label>
          <select className={inputCls} value={organizationId} onChange={(e) => setOrganizationId(e.target.value)}>
            <option value="">Pilih organisasi/departemen...</option>
            {/* Hanya organisasi yang sudah punya kode (2026-10-15) — kode dipakai di nomor dokumen;
                disaring per level kategori (2026-11-04). Organisasi file lama yang tidak sesuai
                level tetap ditampilkan selama kategorinya tidak diubah (dibiarkan, keputusan user). */}
            {reference.organizations
              .filter((o) => o.code && (orgMatchesLevel(o, editOrgLevel) || (o.id === file.organizationId && categoryId === file.categoryId)))
              .map((o) => <option key={o.id} value={o.id}>{o.code} — {o.name}</option>)}
          </select>
        </div>

        <InitiatorPicker value={initiator} onChange={setInitiator} />

        <ValidityTypePicker value={validityType} lockedNote={isSop ? SOP_VALIDITY_NOTE : undefined} onChange={(v) => {
          setValidityType(v);
          if (v === "TETAP") { setEndDate(""); setObsoleteDestinationFolderId(""); }
        }} />

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={labelCls}>Start Date</label>
            <input type="date" className={inputCls} value={startDate} disabled={isSop} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          {validityType === "TEMPORER" && (
            <div>
              <label className={labelCls}>End Date <span className="text-red-500">*</span></label>
              <input type="date" className={inputCls} value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </div>
          )}
        </div>

        {validityType === "TEMPORER" && endDate && (
          <div>
            <label className={labelCls}>Folder Tujuan Obsolete <span className="text-red-500">*</span></label>
            <select className={inputCls} value={obsoleteDestinationFolderId} onChange={(e) => setObsoleteDestinationFolderId(e.target.value)}>
              <option value="">-</option>
              {obsoleteFolders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className={labelCls}>Nomor Dokumen</label>
            <input className={`${inputCls} ${docNumberLocked ? "bg-slate-50 text-slate-500" : ""}`} value={documentNumber} disabled={docNumberLocked} onChange={(e) => setDocumentNumber(e.target.value)} placeholder="Diketik manual, misal nomor arsip lama" />
            {docNumberLocked && <p className="mt-1 text-[11px] text-slate-400">Terkunci — nomor sudah tercap di PDF saat approve.</p>}
          </div>
          <div>
            <label className={labelCls}>MOC Number</label>
            <input className={`${inputCls} ${mocNumberLocked ? "bg-slate-50 text-slate-500" : ""}`} value={mocNumber} disabled={mocNumberLocked} onChange={(e) => setMocNumber(e.target.value)} />
            {mocNumberLocked && <p className="mt-1 text-[11px] text-slate-400">Terkunci — nomor sudah tercap di PDF.</p>}
          </div>
        </div>

        <label className="flex items-center gap-2 text-sm text-slate-600">
          <input type="checkbox" checked={allowDownload} onChange={(e) => setAllowDownload(e.target.checked)} className="rounded border-slate-300" />
          Izinkan download PDF — kalau tidak dicentang, file hanya bisa dilihat lewat viewer
        </label>


        <div className="flex items-center gap-3 pt-2">
          <Button onClick={submit} disabled={saving} className="bg-amber-600 hover:bg-amber-700 text-white flex items-center gap-2">
            {saving && <Loader2 className="w-4 h-4 animate-spin" />}
            {saving ? "Menyimpan..." : "Simpan"}
          </Button>
          <Button variant="outline" onClick={onClose}>Batal</Button>
        </div>
      </div>
    </Modal>
  );
}


// Semua isian form upload dalam satu kartu read-only, khusus Document Approver & superadmin
// (2026-10-15) — supaya approver bisa menilai dokumen lengkap (organisasi, tujuan blast,
// kriteria email, dll.) tanpa harus membuka form Edit yang memang bukan haknya. User biasa
// tetap melihat ringkasan di kartu atas seperti sebelumnya.
function ApproverInfoCard({
  file, reference, blastFolders, notifyCriteria,
}: {
  file: FileDetail; reference: Reference | null; blastFolders: BlastFolderOption[]; notifyCriteria: BlastEmailCriteriaValue;
}) {
  const fmtDate = (d: string | null) => (d ? new Date(d).toLocaleDateString("id-ID", { day: "numeric", month: "long", year: "numeric" }) : "-");
  const fmtDateTime = (d: string | null) => (d ? new Date(d).toLocaleString("id-ID", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "-");
  const org = reference?.organizations.find((o) => o.id === file.organizationId);
  const names = (ids: string[], options: { id: string; name: string }[] | undefined) =>
    ids.map((id) => options?.find((o) => o.id === id)?.name ?? id);
  const buNames = (codes: string[]) => codes.map((c) => reference?.businessUnits.find((b) => b.code === c)?.name ?? c);
  const orgNames = (ids: string[]) => ids.map((id) => {
    const o = reference?.organizations.find((x) => x.id === id);
    return o ? (o.code ? `${o.code} — ${o.name}` : o.name) : id;
  });
  const chips = (items: string[]) => items.length === 0
    ? <span className="text-slate-400">-</span>
    : <span className="flex flex-wrap gap-1">{items.map((t) => <span key={t} className="bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded text-xs">{t}</span>)}</span>;
  const yesNo = (v: boolean) => (v ? "Ya" : "Tidak");
  const criteriaEmpty = !notifyCriteria.branchIds.length && !notifyCriteria.orgIds.length && !notifyCriteria.positionIds.length && !notifyCriteria.businessUnitCodes.length;

  const rows: [string, React.ReactNode][] = [
    ["Kategori", file.category ? `${file.category.code} — ${file.category.name}` : "-"],
    ["Category Type", file.categoryType?.name ?? "-"],
    ["Organisasi/Departemen", org
      ? <span>{org.code ? `${org.code} — ${org.name}` : org.name}{!org.code && <span className="ml-2 text-xs text-amber-600">(kode organisasi belum diisi — segmen organisasi di nomor dokumen akan kosong)</span>}</span>
      : <span className="text-amber-600">Belum diisi</span>],
    ["Folder", file.folder?.name ?? "-"],
    ["Business Unit", chips(buNames(file.businessUnitCodes))],
    ["Branch", chips(names(file.branchIds, reference?.branches.map((b) => ({ id: String(b.id), name: String(b.name) }))))],
    ["Inisiator", file.initiator ? `${file.initiator.name ?? file.initiator.employeeId} (${file.initiator.employeeId})${file.initiatorJobPositionName ? ` · ${file.initiatorJobPositionName}` : ""}` : "-"],
    ["Masa Berlaku", file.validityType === "TEMPORER" ? "Temporer" : "Tetap"],
    ["Berlaku", `${fmtDate(file.startDate)} s/d ${fmtDate(file.endDate)}`],
    ["Folder Tujuan Obsolete", file.obsoleteDestination?.name ?? "-"],
    ["Wajib Document Number", yesNo(file.requiresNumber)],
    ["Izin Download PDF", yesNo(file.allowDownload)],
    ["Blast ke Folder", chips(blastFolders.map((f) => f.path || f.name))],
    ["Kriteria Email Blast", criteriaEmpty ? <span className="text-slate-400">Tidak ada (tidak ada yang di-email)</span> : (
      <div className="space-y-1">
        {notifyCriteria.branchIds.length > 0 && <div><span className="text-xs text-slate-400">Branch: </span>{chips(names(notifyCriteria.branchIds, reference?.branches.map((b) => ({ id: String(b.id), name: String(b.name) }))))}</div>}
        {notifyCriteria.orgIds.length > 0 && <div><span className="text-xs text-slate-400">Organisasi: </span>{chips(orgNames(notifyCriteria.orgIds))}</div>}
        {notifyCriteria.positionIds.length > 0 && <div><span className="text-xs text-slate-400">Jabatan: </span>{chips(names(notifyCriteria.positionIds, reference?.positions.map((b) => ({ id: String(b.id), name: String(b.name) }))))}</div>}
        {notifyCriteria.businessUnitCodes.length > 0 && <div><span className="text-xs text-slate-400">Business Unit: </span>{chips(buNames(notifyCriteria.businessUnitCodes))}</div>}
      </div>
    )],
    ["Diupload oleh", `${file.uploader.name ?? file.uploader.employeeId} (${file.uploader.employeeId}) · ${fmtDateTime(file.createdAt)}`],
    ...(file.approvedAt ? [["Disetujui oleh", `${file.approver?.name ?? "-"} · ${fmtDateTime(file.approvedAt)}${file.approvalNote ? ` · "${file.approvalNote}"` : ""}`] as [string, React.ReactNode]] : []),
    ...(file.rejectedAt ? [["Ditolak oleh", `${file.rejecter?.name ?? "-"} · ${fmtDateTime(file.rejectedAt)}${file.rejectionNote ? ` · "${file.rejectionNote}"` : ""}`] as [string, React.ReactNode]] : []),
  ];

  return (
    <div className="bg-white rounded-xl border border-slate-200 p-6 mb-4">
      <p className="text-sm font-semibold text-slate-700 mb-3 flex items-center gap-2">
        <FileText className="w-4 h-4 text-blue-600" /> Informasi Lengkap Dokumen
        <span className="text-xs font-normal text-slate-400">(hanya terlihat oleh Document Approver &amp; superadmin)</span>
      </p>
      <dl className="grid grid-cols-1 md:grid-cols-[220px_1fr] gap-x-4 gap-y-2 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-slate-500">{label}</dt>
            <dd className="text-slate-700">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
