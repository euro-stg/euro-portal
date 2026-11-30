import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { unauthorized } from "@/lib/api-auth";
import db from "@/lib/db/db";
import { canViewFile, canDownloadProtectedFile, downloadEDocFile, prepareEDocPdfForServe } from "@/lib/edoc";
import { feedbackBlockFor, feedbackPendingMessage, FEEDBACK_PENDING_CODE } from "@/lib/edoc-feedback";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user?.id) return unauthorized();
    const userId = session.user.id;

    const { id } = await params;
    const file = await db.eDocFile.findFirst({ where: { id, deletedAt: null }, select: { id: true, fileUrl: true, title: true, folderId: true, status: true, uploadedBy: true, allowDownload: true, category: { select: { code: true } } } });
    if (!file) return NextResponse.json({ message: "File tidak ditemukan" }, { status: 404 });

    // Sebelumnya cuma cek ACL folder biasa — Document Approver yang tidak punya akses ACL
    // ke folder file itu jadi bisa lihat detailnya (lolos lewat canViewDraftFile) tapi GAGAL
    // buka PDF-nya (404 di sini). Dibenerin 2026-09-21 pakai canViewFile yang konsisten
    // dengan gerbang di GET /api/edoc/file/[id].
    if (!(await canViewFile(userId, file))) return NextResponse.json({ message: "File tidak ditemukan" }, { status: 404 });
    // Feedback wajib SOP (2026-11-30): selama masih ada Feedback SOP yang belum diisi, SOP lain tidak bisa dibuka.
    const fbBlock = await feedbackBlockFor(userId, { id: file.id, status: file.status, categoryCode: file.category.code });
    if (fbBlock) return NextResponse.json({ message: feedbackPendingMessage(fbBlock), code: FEEDBACK_PENDING_CODE, pending: fbBlock }, { status: 403 });
    // Izin download per file (2026-10-07) — file yang diproteksi hanya bisa di-download
    // superadmin & Document Approver (2026-10-28); user lain (termasuk uploader) ikut flag
    // ini. Melihat isinya tetap bisa lewat /view (viewer internal).
    if (!file.allowDownload && !(await canDownloadProtectedFile(userId))) {
      return NextResponse.json({ message: "File ini tidak diizinkan untuk di-download" }, { status: 403 });
    }

    const nextcloudRes = await downloadEDocFile(file.fileUrl).catch(() => null);
    if (!nextcloudRes || !nextcloudRes.ok) {
      return NextResponse.json({ message: "File tidak ditemukan di storage" }, { status: 404 });
    }

    const buffer = await prepareEDocPdfForServe(await nextcloudRes.arrayBuffer(), file.folderId);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${file.title.replace(/[^a-zA-Z0-9._ -]/g, "-")}.pdf"`,
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ message: "Internal Server Error" }, { status: 500 });
  }
}
