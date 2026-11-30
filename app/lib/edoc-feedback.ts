import * as XLSX from "xlsx";
import db from "@/lib/db/db";
import { activeEmployeeWhere } from "@/lib/employee";
import { generateFeedbackExport, getUserBusinessUnits, isSuperadmin, matchCriteriaUsers, type BlastEmailCriteria, type FeedbackQuestionInput } from "@/lib/edoc";

// Feedback wajib untuk Category SOP (2026-11-30).
//  - Feedback dibuat saat upload (POST /api/edoc/file), bertanda mandatory=true untuk Category SOP.
//  - Penerima blast (Kriteria Email Blast file = notify*) yang belum mengisi Feedback SOP yang
//    sudah RELEASE tidak boleh membuka SOP LAIN (view/download/detail) sampai mengisinya.
//    Category non-SOP (IM dll) tidak pernah diblokir. Superadmin & uploader file itu dikecualikan.
//  - Hanya Feedback ber-flag mandatory (dibuat sejak fitur ini) yang menghitung — Feedback lama tidak.

/** Parse & validasi soal Feedback dari input client (aturan sama dengan POST /feedback/[id]/questions). */
export function parseFeedbackQuestions(raw: unknown): { questions: FeedbackQuestionInput[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: "Daftar soal Feedback tidak valid" };
  const questions: FeedbackQuestionInput[] = [];
  for (const q of raw) {
    const type = q?.type === "MULTIPLE_CHOICE" ? "MULTIPLE_CHOICE" : q?.type === "ESSAY" ? "ESSAY" : null;
    const questionText = typeof q?.questionText === "string" ? q.questionText.trim() : "";
    if (!type || !questionText) return { error: "Setiap soal Feedback wajib punya tipe (Essay/Pilihan Ganda) dan teks pertanyaan" };
    const options: string[] = Array.isArray(q?.options) ? q.options.filter((o: unknown): o is string => typeof o === "string" && !!o.trim()).map((o: string) => o.trim()) : [];
    if (type === "MULTIPLE_CHOICE" && options.length < 2) return { error: "Soal pilihan ganda butuh minimal 2 opsi" };
    questions.push({ type, questionText, options: type === "MULTIPLE_CHOICE" ? options : [] });
  }
  return { questions };
}

export type PendingFeedback = { fileId: string; title: string; documentNumber: string | null };

export const FEEDBACK_PENDING_CODE = "FEEDBACK_PENDING";
export const feedbackPendingMessage = (pending: PendingFeedback[]) =>
  `Anda belum mengisi Feedback wajib SOP: ${pending.slice(0, 3).map((p) => p.documentNumber ?? p.title).join(", ")}${pending.length > 3 ? ` (+${pending.length - 3} lainnya)` : ""}. Isi dulu sebelum membuka SOP lain.`;

const SOP_CATEGORY = { code: { startsWith: "SOP", mode: "insensitive" as const } };

/** Feedback SOP wajib yang BELUM diisi userId (kosong = tidak ada kewajiban). */
export async function getPendingMandatoryFeedback(userId: string): Promise<PendingFeedback[]> {
  const candidates = await db.eDocFile.findMany({
    where: {
      deletedAt: null, status: "RELEASE", category: SOP_CATEGORY, folder: { type: { not: "OBSOLETE" } },
      uploadedBy: { not: userId },
      feedback: { is: { mandatory: true, questions: { some: {} }, responses: { none: { userId } } } },
    },
    select: {
      id: true, title: true, documentNumber: true,
      notifyBranchIds: true, notifyOrgIds: true, notifyPositionIds: true, notifyBusinessUnitCodes: true,
    },
  });
  if (candidates.length === 0) return [];
  if (await isSuperadmin(userId)) return [];

  const user = await db.user.findFirst({
    where: { id: userId, ...activeEmployeeWhere() },
    select: { branchId: true, organizationId: true, jobPositionId: true },
  });
  if (!user) return [];

  // Organisasi user + semua induknya (kriteria Organisasi mencakup turunannya).
  const orgChain = new Set<string>();
  if (user.organizationId) {
    const orgs = await db.organization.findMany({ where: { deletedAt: null }, select: { id: true, parentOrganizationId: true } });
    const parentOf = new Map(orgs.map((o) => [o.id, o.parentOrganizationId]));
    for (let cur: string | null | undefined = user.organizationId, i = 0; cur && i < 20; cur = parentOf.get(cur), i++) orgChain.add(cur);
  }
  const needsBu = candidates.some((f) => f.notifyBusinessUnitCodes.length > 0);
  const userBus = needsBu ? await getUserBusinessUnits(userId) : [];

  return candidates
    .filter((f) =>
      (!!user.branchId && f.notifyBranchIds.includes(user.branchId)) ||
      f.notifyOrgIds.some((id) => orgChain.has(id)) ||
      (!!user.jobPositionId && f.notifyPositionIds.includes(user.jobPositionId)) ||
      f.notifyBusinessUnitCodes.some((c) => userBus.includes(c)))
    .map((f) => ({ fileId: f.id, title: f.title, documentNumber: f.documentNumber }));
}

/** Kalau userId memang harus diblokir membuka `file` (SOP lain saat masih ada Feedback wajib), kembalikan daftar yang pending. */
export async function feedbackBlockFor(userId: string, file: { id: string; status: string; categoryCode: string | null | undefined }): Promise<PendingFeedback[] | null> {
  // Hanya SOP yang sudah terbit (RELEASE) — draft/ditolak dibuka approver/uploader untuk bekerja, tidak ikut diblokir.
  if (file.status !== "RELEASE" || !file.categoryCode || !file.categoryCode.trim().toUpperCase().startsWith("SOP")) return null;
  const pending = await getPendingMandatoryFeedback(userId);
  if (pending.length === 0 || pending.some((p) => p.fileId === file.id)) return null;
  return pending;
}

/** Keterserapan satu Feedback: berapa penerima blast (aktif) vs berapa yang sudah mengisi, plus yang belum. */
export async function getFeedbackAudience(feedbackId: string) {
  const fb = await db.eDocFeedback.findUnique({
    where: { id: feedbackId },
    select: {
      responses: { select: { userId: true } },
      file: { select: { notifyBranchIds: true, notifyOrgIds: true, notifyPositionIds: true, notifyBusinessUnitCodes: true } },
    },
  });
  if (!fb) return null;
  const criteria: BlastEmailCriteria = {
    branchIds: fb.file.notifyBranchIds, orgIds: fb.file.notifyOrgIds,
    positionIds: fb.file.notifyPositionIds, businessUnitCodes: fb.file.notifyBusinessUnitCodes,
  };
  const recipients = await matchCriteriaUsers(criteria, { requireEmail: false });
  const responded = new Set(fb.responses.map((r) => r.userId));
  const respondedRecipients = recipients.filter((r) => responded.has(r.id)).length;
  const pendingIds = recipients.filter((r) => !responded.has(r.id)).map((r) => r.id);
  return { recipients: recipients.length, responded: respondedRecipients, totalResponses: responded.size, pendingIds };
}

/** Export respons + dua sheet monitoring keterserapan: "Ringkasan" (headcount penerima vs terisi) & "Belum Mengisi". */
export async function generateFeedbackExportWithAudience(feedbackId: string): Promise<Buffer> {
  const base = await generateFeedbackExport(feedbackId);
  const audience = await getFeedbackAudience(feedbackId);
  if (!audience) return base;

  const workbook = XLSX.read(base, { type: "buffer" });
  const pct = audience.recipients ? Math.round((audience.responded / audience.recipients) * 100) : 0;
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ["Ringkasan Keterserapan Feedback"],
    ["Jumlah penerima (sesuai Kriteria Email Blast)", audience.recipients],
    ["Sudah mengisi Feedback", audience.responded],
    ["Belum mengisi Feedback", audience.recipients - audience.responded],
    ["Persentase terisi", `${pct}%`],
    ["Total respons masuk (termasuk di luar kriteria)", audience.totalResponses],
  ]), "Ringkasan");

  const pending = audience.pendingIds.length
    ? await db.user.findMany({
        where: { id: { in: audience.pendingIds } }, orderBy: { name: "asc" },
        select: { name: true, employeeId: true, organizationName: true, branchName: true, jobPositionName: true },
      })
    : [];
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ["Nama", "NIK", "Departemen/Organisasi", "Cabang", "Jabatan"],
    ...pending.map((u) => [u.name ?? "-", u.employeeId, u.organizationName ?? "", u.branchName ?? "", u.jobPositionName ?? ""]),
  ]), "Belum Mengisi");
  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
