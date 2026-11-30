import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { unauthorized } from "@/lib/api-auth";
import db from "@/lib/db/db";
import { isSuperadmin, isEDocDocumentApprover, uploadEDocFileToFolder, stampEDocPdf, withRevisionCode, type EDocStamp } from "@/lib/edoc";
import { isSopCategory } from "@/lib/edoc-org-level";

export const maxDuration = 60;

const ALLOWED_MIME = ["application/pdf"];

// Revisi TIDAK memicu approval ulang dan TIDAK mengubah documentNumber/mocNumber — versi
// baru langsung aktif, versi lama dicatat di EDocFileRevisionLog untuk audit. Feedback yang
// sudah masuk terhadap file ini juga tidak terpengaruh (dibiarkan apa adanya). PENGECUALIAN:
// kalau file sedang REJECTED, revisi otomatis balik status-nya ke DRAFT (resubmit — masuk
// lagi ke antrian Approval Document), catatan reject lama dibiarkan sebagai jejak historis
// (tidak dihapus, cuma tidak lagi relevan untuk status yang aktif).
//
// Category SOP (2026-11-30): file yang SUDAH RELEASE lalu diganti → nomor urut tetap, kode revisi di
// belakang nomor naik ("…/R.00" → "…/R.01"), dan nomor baru distempel ulang di PDF yang baru
// (posisi & watermark sama seperti saat approve). Revisi sebelum terbit (DRAFT/REJECTED) tidak
// menaikkan nomor revisi karena belum ada nomor dokumen.
//
// Akses (dipertegas 2026-09-15, sama seperti aturan DELETE): uploader boleh revisi HANYA
// selagi file belum lolos approval resmi (requiresNumber=false, ATAU masih DRAFT/REJECTED).
// Begitu file requiresNumber sudah RELEASE (sudah punya Document Number resmi), cuma
// superadmin & Document Approver (2026-11-30) yang boleh revisi — uploader sendiri pun tidak lagi cukup.
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user?.id) return unauthorized();
    const userId = session.user.id;

    const { id } = await params;
    const existing = await db.eDocFile.findFirst({ where: { id, deletedAt: null }, include: { category: { select: { code: true } } } });
    if (!existing) return NextResponse.json({ message: "File tidak ditemukan" }, { status: 404 });

    const [superadmin, approver] = await Promise.all([isSuperadmin(userId), isEDocDocumentApprover(userId)]);
    const isUploader = existing.uploadedBy === userId;
    const canRevise = superadmin || (approver && existing.status === "RELEASE") || (isUploader && (!existing.requiresNumber || existing.status === "DRAFT" || existing.status === "REJECTED"));
    if (!canRevise) {
      const message = isUploader
        ? "File yang sudah di-approve (punya Document Number resmi) hanya bisa direvisi oleh superadmin atau Document Approver"
        : "Hanya pembuat file atau superadmin yang bisa merevisi file ini";
      return NextResponse.json({ message }, { status: 403 });
    }

    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    if (!file) return NextResponse.json({ message: "File wajib diupload" }, { status: 400 });
    if (!ALLOWED_MIME.includes(file.type) && !file.name.toLowerCase().endsWith(".pdf")) {
      return NextResponse.json({ message: "Hanya file PDF yang diperbolehkan" }, { status: 400 });
    }

    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "-");
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const filename = `${ts}-${safeName}`;
    const original = await file.arrayBuffer();
    let buffer: ArrayBuffer | Uint8Array = original;

    // SOP yang sudah terbit: naikkan nomor revisi + stempel ulang nomor barunya.
    let revisionNo = existing.revisionNo;
    let documentNumber = existing.documentNumber;
    if (isSopCategory(existing.category.code) && existing.status === "RELEASE" && existing.documentNumber) {
      const nextNo = withRevisionCode(existing.documentNumber, existing.revisionNo + 1);
      if (nextNo) {
        revisionNo = existing.revisionNo + 1;
        documentNumber = nextNo;
        try {
          const watermark = await db.eDocWatermarkConfig.findUnique({ where: { categoryId: existing.categoryId } });
          const stamps: EDocStamp[] = [{ text: nextNo, corner: "TOP_LEFT" }];
          if (watermark) stamps.push({ text: watermark.text, corner: "BOTTOM_LEFT", color: watermark.color, allPages: true });
          buffer = await stampEDocPdf(original, stamps);
        } catch (e) {
          console.error("[edoc] gagal stempel PDF revisi — melanjutkan tanpa stempel", e);
        }
      } else {
        console.warn(`[edoc] nomor ${existing.documentNumber} tidak berakhiran R.xx — nomor revisi tidak dinaikkan`);
      }
    }
    const newFileUrl = await uploadEDocFileToFolder(buffer, filename, existing.folderId);

    const [, updated] = await db.$transaction([
      db.eDocFileRevisionLog.create({
        data: { fileId: id, previousFileUrl: existing.fileUrl, replacedBy: userId },
      }),
      db.eDocFile.update({
        where: { id },
        data: { fileUrl: newFileUrl, status: existing.status === "REJECTED" ? "DRAFT" : existing.status, revisionNo, documentNumber },
      }),
    ]);

    return NextResponse.json({ data: updated });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ message: "Internal Server Error" }, { status: 500 });
  }
}
