import { getBlastInfoForFiles } from "@/lib/edoc-blast-info";
import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { unauthorized } from "@/lib/api-auth";
import db from "@/lib/db/db";
import { resolveFolderContentAccess, uploadEDocFileToFolder, isSuperadmin, isEDocDocumentApprover, edocExpiryCutoff, getCategoryNumbering, type FeedbackQuestionInput } from "@/lib/edoc";
import { checkValidity, resolveInitiator } from "@/lib/edoc-file-fields";
import { parseFeedbackQuestions } from "@/lib/edoc-feedback";
import { categoryOrgLevel, orgLevelLabel, orgMatchesLevel, SINGLE_BU_MESSAGE, isSopCategory, todayWibDate } from "@/lib/edoc-org-level";
import { createReplacements, parseReplacementInput, validateReplacements, type ReplacementInput } from "@/lib/im-replacement";

export const maxDuration = 60;

const PAGE_SIZE = 30;

// List file dalam satu folder, dengan cursor pagination (2026-09-22 — folder hasil Bulk
// Import bisa berisi ratusan file, sebelumnya semua dimuat sekaligus tanpa batas). Filter
// endDate adalah sumber kebenaran visibility di folder NORMAL — diterapkan terlepas dari
// apakah physical move (relocateExpiredFiles, sekarang dipanggil dari GET /api/edoc/me,
// bukan di sini lagi — lihat catatan di sana) sudah jalan atau belum, supaya file yang
// sudah lewat endDate langsung hilang dari pandangan folder asalnya. (endDate dulu punya
// pasangan field terpisah "expiryDate" — digabung 2026-09-14.) TAPI filter ini SENGAJA
// dilewati saat folder yang di-browse adalah folder Obsolete itu sendiri (2026-10-01) —
// lihat catatan di visibilityFilter di bawah.
//
// Cursor cuma jalan di atas `ownFiles` (file yang folderId-nya PERSIS folder ini) — Blast
// links (file dari folder lain yang ditautkan ke sini) SENGAJA cuma diambil di halaman
// PERTAMA (cursor kosong), tidak ikut dipaginate terpisah. Trade-off yang disadari: Blast
// biasanya sedikit (fitur cross-link sesekali, bukan sumber volume utama), jadi
// disederhanakan supaya tidak perlu 2 cursor independen yang di-merge — kalau nanti
// jumlah Blast per folder ternyata besar juga, ini perlu direvisi.
export async function GET(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) return unauthorized();
    const userId = session.user.id;

    const { searchParams } = new URL(request.url);
    const folderId = searchParams.get("folderId");
    const cursor = searchParams.get("cursor");
    if (!folderId) return NextResponse.json({ message: "folderId wajib diisi" }, { status: 400 });

    const access = await resolveFolderContentAccess(userId, folderId);
    if (!access.folder) return NextResponse.json({ message: "Folder tidak ditemukan" }, { status: 404 });
    if (!access.canRead) return NextResponse.json({ message: "Folder tidak ditemukan" }, { status: 404 }); // hidden, not 403

    const fileSelect = {
      id: true, title: true, description: true, categoryId: true, categoryTypeId: true,
      businessUnitCodes: true, branchIds: true, organizationId: true, startDate: true, endDate: true,
      fileUrl: true, requiresNumber: true, documentNumber: true, mocNumber: true, status: true,
      bulkImported: true, numberYear: true, numberSeq: true, uploadedBy: true, approvedAt: true, createdAt: true, updatedAt: true,
      category: { select: { id: true, code: true, name: true } },
      categoryType: { select: { id: true, code: true, name: true } },
    } as const;
    // Filter endDate SENGAJA tidak berlaku saat browsing MASUK ke folder Obsolete itu
    // sendiri (2026-10-01, bug nyata ditemukan user: file yang sudah benar-benar
    // direlokasi ke folder Obsolete-nya tetap tidak kelihatan SAMA SEKALI di situ juga,
    // karena filter ini sebelumnya diterapkan buta ke SEMUA folder tanpa kecuali —
    // termasuk arsip tujuannya sendiri, yang justru TUJUANNYA memang menyimpan file yang
    // sudah expired supaya tetap bisa dilihat, bukan disembunyikan lagi).
    const visibilityFilter = access.folder.type === "OBSOLETE"
      ? { deletedAt: null }
      : { deletedAt: null, OR: [{ endDate: null }, { endDate: { gt: edocExpiryCutoff() } }] };

    // Blast ikut folder asal file (2026-11-12): selama folder asalnya normal, file tampil di
    // folder Blast-nya; begitu folder asalnya Obsolete, file tampil di SUB-FOLDER Obsolete dari
    // folder Blast itu (semua sub-folder Obsolete-nya), tidak lagi di folder Blast-nya sendiri.
    // Sama dengan getEffectiveBlastFolderIds yang dipakai cek akses.
    const parentFolderId = access.folder.type === "OBSOLETE"
      ? (await db.eDocFolder.findUnique({ where: { id: folderId }, select: { parentFolderId: true } }))?.parentFolderId ?? null
      : null;
    const blastWhere = access.folder.type === "OBSOLETE"
      ? (parentFolderId ? { folderId: parentFolderId, file: { ...visibilityFilter, folder: { type: "OBSOLETE" } } } : null)
      : { folderId, file: { ...visibilityFilter, folder: { type: { not: "OBSOLETE" } } } };

    // Isi listing = file yang folderId-nya PERSIS folder ini, DITAMBAH (halaman pertama
    // saja) file dari folder lain yang "Blast" ke sini (link, bukan copy — lihat
    // EDocFileBlastFolder). Filter visibility (endDate) berlaku sama untuk keduanya, jadi
    // file yang sudah expired hilang dari blast-nya juga, bukan cuma dari folder aslinya.
    // `take: PAGE_SIZE + 1` — ambil 1 ekstra buat tahu masih ada lanjutannya atau tidak,
    // tanpa perlu query count terpisah.
    // Filter tahun / urut counter (2026-12-18, list IM): file di folder ini dimuat sekaligus (folder
    // berisi puluhan–ratusan file), difilter & diurutkan di memori, lalu dipaginate dengan cursor id.
    // Tanpa param ini jalur normal di bawah dipakai persis seperti sebelumnya.
    const yearParam = Number(searchParams.get("year"));
    const sortParam = searchParams.get("sort");
    const counterSort = sortParam === "counter_desc" || sortParam === "counter_asc";
    if ((Number.isInteger(yearParam) && yearParam > 0) || counterSort) {
      const [ownAll, blastAll, sa, ap] = await Promise.all([
        db.eDocFile.findMany({ where: { folderId, ...visibilityFilter }, select: fileSelect }),
        blastWhere ? db.eDocFileBlastFolder.findMany({ where: blastWhere, select: { file: { select: fileSelect } } }) : Promise.resolve([]),
        isSuperadmin(userId), isEDocDocumentApprover(userId),
      ]);
      const bypass = sa || ap;
      const byId = new Map(ownAll.map((f) => [f.id, f]));
      for (const l of blastAll) if (!byId.has(l.file.id)) byId.set(l.file.id, l.file);
      const blastedIds = new Set(blastAll.map((l) => l.file.id));
      const visible = Array.from(byId.values()).filter((f) => bypass || (f.status !== "DRAFT" && f.status !== "REJECTED") || f.uploadedBy === userId);
      const availableYears = Array.from(new Set(visible.map((f) => f.numberYear).filter((y): y is number => y !== null))).sort((a, b) => b - a);
      let list = Number.isInteger(yearParam) && yearParam > 0 ? visible.filter((f) => f.numberYear === yearParam) : visible;
      if (counterSort) {
        const dir = sortParam === "counter_desc" ? -1 : 1;
        // Tahun lalu counter; file tanpa nomor terbaca (null) selalu di paling bawah.
        list = [...list].sort((a, b) => {
          const an = a.numberSeq === null, bn = b.numberSeq === null;
          if (an !== bn) return an ? 1 : -1;
          if (!an) {
            const dy = ((a.numberYear ?? 0) - (b.numberYear ?? 0)) * dir;
            if (dy) return dy;
            const ds = ((a.numberSeq ?? 0) - (b.numberSeq ?? 0)) * dir;
            if (ds) return ds;
          }
          return a.id < b.id ? 1 : -1;
        });
      } else {
        list = [...list].sort((a, b) => (b.createdAt.getTime() - a.createdAt.getTime()) || (a.id < b.id ? 1 : -1));
      }
      const start = cursor ? Math.max(0, list.findIndex((f) => f.id === cursor) + 1) : 0;
      const page = list.slice(start, start + PAGE_SIZE);
      const hasMoreCustom = start + PAGE_SIZE < list.length;
      const blastInfoCustom = await getBlastInfoForFiles(page, { userId, privileged: bypass });
      return NextResponse.json({
        data: page.map((f) => ({ ...f, isBlasted: blastedIds.has(f.id), blastInfo: blastInfoCustom.get(f.id) ?? null })),
        canWrite: access.canWrite, hasMore: hasMoreCustom, nextCursor: hasMoreCustom ? page[page.length - 1]?.id ?? null : null,
        totalCount: cursor ? null : list.length, availableYears,
      });
    }

    const [ownFilesRaw, blastLinks] = await Promise.all([
      db.eDocFile.findMany({
        where: { folderId, ...visibilityFilter },
        select: fileSelect,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: PAGE_SIZE + 1,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      }),
      cursor || !blastWhere
        ? Promise.resolve([])
        : db.eDocFileBlastFolder.findMany({
            where: blastWhere,
            select: { file: { select: fileSelect } },
          }),
    ]);
    const hasMore = ownFilesRaw.length > PAGE_SIZE;
    const ownFiles = ownFilesRaw.slice(0, PAGE_SIZE);
    const nextCursor = hasMore ? ownFiles[ownFiles.length - 1]?.id ?? null : null;

    // De-dupe by id (defense-in-depth) — kalau file kebetulan sudah pernah ke-blast ke
    // folder yang sama dengan folder asalnya sendiri (bug lama di POST .../blast yang
    // salah bandingkan id, sudah diperbaiki 2026-09-21, tapi row EDocFileBlastFolder yang
    // sudah kadung dibuat sebelum fix ini tidak dibersihkan otomatis), file itu bisa muncul
    // dobel di sini — bikin React key collision di listing. ownFiles diprioritaskan (union
    // Map, bukan concat biasa) supaya data yang dipakai tetap dari sumber utamanya.
    const filesById = new Map(ownFiles.map((f) => [f.id, f]));
    for (const l of blastLinks) if (!filesById.has(l.file.id)) filesById.set(l.file.id, l.file);
    const files = Array.from(filesById.values());
    const blastedFileIds = new Set(blastLinks.map((l) => l.file.id));

    // DRAFT hanya kelihatan oleh superadmin, uploader-nya sendiri, atau Document Approver
    // (pool global) — bukan sekadar siapa saja yang punya ACL baca folder ini. Perhatikan:
    // filter ini jalan SETELAH pagination di atas, jadi 1 halaman bisa mengembalikan lebih
    // sedikit dari PAGE_SIZE kalau sebagian isinya DRAFT yang tidak terlihat user ini —
    // trade-off yang diterima (client tetap terus "load more" selama hasMore true).
    const [superadmin, approver] = await Promise.all([isSuperadmin(userId), isEDocDocumentApprover(userId)]);
    const draftBypass = superadmin || approver;
    const visibleFiles = (draftBypass ? files : files.filter((f) => (f.status !== "DRAFT" && f.status !== "REJECTED") || f.uploadedBy === userId))
      .map((f) => ({ ...f, isBlasted: blastedFileIds.has(f.id) }));

    // Info Blast di folder asal (nama folder tujuan / "Belum di-blast") — lihat edoc-blast-info.ts.
    const blastInfo = await getBlastInfoForFiles(visibleFiles, { userId, privileged: draftBypass });
    const visibleFilesWithBlast = visibleFiles.map((f) => ({ ...f, blastInfo: blastInfo.get(f.id) ?? null }));

    // Total file yang BENAR-BENAR terlihat user ini di folder ini (2026-09-22 — ditampilkan
    // di atas daftar file, bukan di tile folder seperti percobaan pertama) — hanya dihitung
    // di halaman pertama (`!cursor`), bukan diulang tiap "load more". Query terpisah,
    // minim kolom (id/status/uploadedBy saja, bukan fileSelect lengkap) supaya tetap murah
    // meski folder isinya ratusan file — replikasi logic dedupe+visibility yang sama
    // seperti listing di atas, tapi TANPA `take`, jadi mencakup SEMUA file, bukan cuma
    // halaman ini.
    let totalCount: number | null = null;
    let availableYears: number[] = [];
    if (!cursor) {
      const [allOwnIds, allBlastLinks] = await Promise.all([
        db.eDocFile.findMany({ where: { folderId, ...visibilityFilter }, select: { id: true, status: true, uploadedBy: true, numberYear: true } }),
        blastWhere ? db.eDocFileBlastFolder.findMany({
          where: blastWhere,
          select: { file: { select: { id: true, status: true, uploadedBy: true, numberYear: true } } },
        }) : Promise.resolve([]),
      ]);
      const allById = new Map(allOwnIds.map((f) => [f.id, f]));
      for (const l of allBlastLinks) if (!allById.has(l.file.id)) allById.set(l.file.id, l.file);
      const allVisible = draftBypass
        ? Array.from(allById.values())
        : Array.from(allById.values()).filter((f) => (f.status !== "DRAFT" && f.status !== "REJECTED") || f.uploadedBy === userId);
      totalCount = allVisible.length;
      availableYears = Array.from(new Set(allVisible.map((f) => f.numberYear).filter((y): y is number => y !== null))).sort((a, b) => b - a);
    }

    return NextResponse.json({ data: visibleFilesWithBlast, canWrite: access.canWrite, hasMore, nextCursor, totalCount, availableYears });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ message: "Internal Server Error" }, { status: 500 });
  }
}

const ALLOWED_MIME = ["application/pdf"];

export async function POST(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) return unauthorized();
    const userId = session.user.id;

    const formData = await request.formData();
    const file = formData.get("file") as File | null;
    const folderId = formData.get("folderId") as string | null;
    const title = (formData.get("title") as string | null)?.trim();
    const description = (formData.get("description") as string | null)?.trim() || null;
    const categoryId = formData.get("categoryId") as string | null;
    const categoryTypeId = (formData.get("categoryTypeId") as string | null) || null;
    const businessUnitCodes = formData.getAll("businessUnitCodes").map(String).filter(Boolean);
    const branchIds = formData.getAll("branchIds").map(String).filter(Boolean);
    const organizationId = (formData.get("organizationId") as string | null) || null;
    const startDateRaw = formData.get("startDate") as string | null;
    const validityTypeRaw = (formData.get("validityType") as string | null) || null;
    // Dokumen TETAP tidak punya End Date / folder Obsolete — diabaikan walau terkirim.
    const isTetap = validityTypeRaw === "TETAP";
    const endDateRaw = isTetap ? null : (formData.get("endDate") as string | null);
    const obsoleteDestinationFolderId = isTetap ? null : ((formData.get("obsoleteDestinationFolderId") as string | null) || null);
    const initiatorIdRaw = (formData.get("initiatorId") as string | null) || null;
    const initiatorJobPositionRaw = (formData.get("initiatorJobPositionName") as string | null) || null;
    const blastFolderIds = formData.getAll("blastFolderIds").map(String).filter(Boolean);
    // Kriteria Email Blast (2026-09-30) — independen dari blastFolderIds di atas, lihat
    // catatan di schema.prisma EDocFile.notify*.
    const notifyBranchIds = formData.getAll("notifyBranchIds").map(String).filter(Boolean);
    const notifyOrgIds = formData.getAll("notifyOrgIds").map(String).filter(Boolean);
    const notifyPositionIds = formData.getAll("notifyPositionIds").map(String).filter(Boolean);
    const notifyBusinessUnitCodes = formData.getAll("notifyBusinessUnitCodes").map(String).filter(Boolean);
    // Document Number/approval sekarang WAJIB untuk semua file — tidak lagi opsional dari
    // client (dihapus dari form upload 2026-09-18), selalu true terlepas dari apa yang
    // dikirim.
    const requiresNumber = true;
    // Default TIDAK bisa download (2026-10-07) — cuma true kalau dicentang eksplisit di form.
    const allowDownload = formData.get("allowDownload") === "true";

    if (!folderId) return NextResponse.json({ message: "folderId wajib diisi" }, { status: 400 });
    if (!title) return NextResponse.json({ message: "Title wajib diisi" }, { status: 400 });
    if (!categoryId) return NextResponse.json({ message: "Category wajib dipilih" }, { status: 400 });
    // Wajib sejak 2026-10-15 — sumber token ORG_DEPT_CODE di nomor dokumen; dulu opsional
    // sehingga segmen organisasi di nomor dokumen bisa kosong diam-diam.
    if (!organizationId) return NextResponse.json({ message: "Organisasi/Departemen wajib dipilih" }, { status: 400 });
    const org = await db.organization.findFirst({ where: { id: organizationId, deletedAt: null }, select: { code: true, parentOrganizationId: true } });
    if (!org) return NextResponse.json({ message: "Organisasi/Departemen tidak ditemukan" }, { status: 400 });
    if (!org.code?.trim()) {
      return NextResponse.json({ message: "Organisasi/Departemen ini belum punya kode — isi kodenya di Master Organization dulu" }, { status: 400 });
    }
    if (!file) return NextResponse.json({ message: "File wajib diupload" }, { status: 400 });
    if (!ALLOWED_MIME.includes(file.type) && !file.name.toLowerCase().endsWith(".pdf")) {
      return NextResponse.json({ message: "Hanya file PDF yang diperbolehkan" }, { status: 400 });
    }

    const access = await resolveFolderContentAccess(userId, folderId);
    if (!access.folder) return NextResponse.json({ message: "Folder tidak ditemukan" }, { status: 404 });
    if (!access.canWrite) return NextResponse.json({ message: "Anda tidak memiliki akses tulis ke folder ini" }, { status: 403 });
    if (access.folder.type === "OBSOLETE") {
      return NextResponse.json({ message: "Tidak bisa upload langsung ke folder Obsolete" }, { status: 400 });
    }

    const category = await db.eDocCategory.findFirst({ where: { id: categoryId, deletedAt: null } });
    if (!category) return NextResponse.json({ message: "Category tidak ditemukan" }, { status: 404 });
    // Level organisasi per kategori (2026-11-04): IM = Departemen, SOP = Sub Departemen; plus
    // aturan dari Number Format (2026-11-12): nomor per Sub Departemen / per Business Unit.
    const numbering = (await getCategoryNumbering([category.id])).get(category.id);
    const orgLevel = categoryOrgLevel({ code: category.code, numbering });
    if (!orgMatchesLevel(org, orgLevel)) {
      return NextResponse.json({ message: `Category ${category.code} hanya boleh memilih ${orgLevelLabel(orgLevel!)}` }, { status: 400 });
    }
    if (numbering?.singleBusinessUnit && businessUnitCodes.length !== 1) {
      return NextResponse.json({ message: SINGLE_BU_MESSAGE }, { status: 400 });
    }
    // Category SOP (2026-11-12): Masa Berlaku wajib Tetap; Start Date dipaksa = hari upload (WIB).
    const isSop = isSopCategory(category.code);
    if (isSop && validityTypeRaw !== "TETAP") {
      return NextResponse.json({ message: "Category SOP: Masa Berlaku harus Tetap" }, { status: 400 });
    }

    // Feedback dibuat saat upload (2026-11-30). Category SOP: wajib, minimal 1 soal, dan jadi
    // Feedback wajib bagi penerima blast (lihat app/lib/edoc-feedback.ts). Category lain: opsional.
    let feedbackQuestions: FeedbackQuestionInput[] = [];
    const feedbackRaw = formData.get("feedbackQuestions") as string | null;
    if (feedbackRaw) {
      let parsedFb: unknown;
      try { parsedFb = JSON.parse(feedbackRaw); } catch { return NextResponse.json({ message: "Data soal Feedback tidak valid" }, { status: 400 }); }
      const fb = parseFeedbackQuestions(parsedFb);
      if ("error" in fb) return NextResponse.json({ message: fb.error }, { status: 400 });
      feedbackQuestions = fb.questions;
    }
    if (isSop && feedbackQuestions.length === 0) {
      return NextResponse.json({ message: "Category SOP: Feedback wajib dibuat — tambahkan minimal 1 soal" }, { status: 400 });
    }

    if (categoryTypeId) {
      const categoryType = await db.eDocCategoryType.findFirst({ where: { id: categoryTypeId, categoryId, deletedAt: null } });
      if (!categoryType) return NextResponse.json({ message: "Category Type tidak sesuai dengan Category" }, { status: 400 });
    }

    const endDate = endDateRaw ? new Date(endDateRaw) : null;
    const validity = checkValidity(validityTypeRaw, endDate);
    if (validity.error) return NextResponse.json({ message: validity.error }, { status: 400 });
    const initiator = await resolveInitiator(initiatorIdRaw, initiatorJobPositionRaw);
    if ("error" in initiator) return NextResponse.json({ message: initiator.error }, { status: 400 });
    if (endDate) {
      if (isNaN(endDate.getTime())) return NextResponse.json({ message: "End date tidak valid" }, { status: 400 });
      if (!obsoleteDestinationFolderId) {
        return NextResponse.json({ message: "Pilih folder tujuan Obsolete jika mengisi end date" }, { status: 400 });
      }
      const dest = await db.eDocFolder.findFirst({ where: { id: obsoleteDestinationFolderId, deletedAt: null } });
      if (!dest || dest.type !== "OBSOLETE") {
        return NextResponse.json({ message: "Folder tujuan harus bertipe Obsolete" }, { status: 400 });
      }
    }

    // Blast — file yang sama juga muncul di listing folder lain (link, bukan copy fisik).
    // Bebas pilih folder manapun (TIDAK butuh akses write ke folder tujuan — beda dengan
    // upload biasa) — cuma tidak boleh ke folder Obsolete, sama seperti tidak boleh upload
    // langsung ke situ. Divalidasi sekarang, sebelum PDF diupload.
    const uniqueBlastFolderIds = Array.from(new Set(blastFolderIds.filter((id) => id !== folderId)));
    for (const bfId of uniqueBlastFolderIds) {
      const blastFolder = await db.eDocFolder.findFirst({ where: { id: bfId, deletedAt: null }, select: { type: true } });
      if (!blastFolder) return NextResponse.json({ message: "Folder tujuan blast tidak ditemukan" }, { status: 404 });
      if (blastFolder.type === "OBSOLETE") return NextResponse.json({ message: "Tidak bisa blast ke folder Obsolete" }, { status: 400 });
    }

    // IM yang digantikan (2026-11-05) — divalidasi sebelum PDF diupload.
    let replacements: ReplacementInput[] = [];
    const replacementsRaw = formData.get("replacements") as string | null;
    if (replacementsRaw) {
      if (category.code !== "IM") return NextResponse.json({ message: "Penggantian dokumen hanya untuk Category IM" }, { status: 400 });
      let parsed: unknown;
      try { parsed = JSON.parse(replacementsRaw); } catch { return NextResponse.json({ message: "Data IM yang digantikan tidak valid" }, { status: 400 }); }
      const links = parseReplacementInput(parsed);
      if ("error" in links) return NextResponse.json({ message: links.error }, { status: 400 });
      const err = await validateReplacements(null, links);
      if (err) return NextResponse.json({ message: err }, { status: 400 });
      replacements = links;
    }

    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "-");
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const filename = `${ts}-${safeName}`;
    const buffer = await file.arrayBuffer();
    // Pesan error dari Nextcloud (status HTTP + body respons, sudah termasuk di dalam
    // Error-nya — lihat uploadToNextcloud) ditampilkan apa adanya, bukan ditelan jadi
    // "Internal Server Error" generik — biar limit ukuran file (kalau memang itu
    // penyebabnya) langsung kelihatan di UI, bukan cuma di log server (2026-09-22).
    let fileUrl: string;
    try {
      fileUrl = await uploadEDocFileToFolder(buffer, filename, folderId);
    } catch (e) {
      console.error("[edoc] upload gagal ke Nextcloud", e);
      return NextResponse.json({ message: e instanceof Error ? e.message : "Gagal upload ke Nextcloud" }, { status: 502 });
    }

    // File + blast folder + penggantian IM dalam SATU transaksi.
    const created = await db.$transaction(async (tx) => {
      const file = await tx.eDocFile.create({
        data: {
          folderId,
          title,
          description,
          categoryId,
          categoryTypeId,
          businessUnitCodes,
          branchIds,
          organizationId,
          notifyBranchIds,
          notifyOrgIds,
          notifyPositionIds,
          notifyBusinessUnitCodes,
          startDate: isSop ? new Date(todayWibDate()) : startDateRaw ? new Date(startDateRaw) : null,
          endDate,
          obsoleteDestinationFolderId,
          validityType: validity.value,
          initiatorId: initiator.initiatorId,
          initiatorJobPositionName: initiator.initiatorJobPositionName,
          fileUrl,
          requiresNumber,
          allowDownload,
          status: "DRAFT",
          uploadedBy: userId,
        },
      });

      if (feedbackQuestions.length > 0) {
        await tx.eDocFeedback.create({
          data: {
            fileId: file.id, createdBy: userId, mandatory: isSop,
            questions: { create: feedbackQuestions.map((q, i) => ({ order: i, type: q.type, questionText: q.questionText, options: q.options })) },
          },
        });
      }

      if (uniqueBlastFolderIds.length > 0) {
        await tx.eDocFileBlastFolder.createMany({
          data: uniqueBlastFolderIds.map((bfId) => ({ fileId: file.id, folderId: bfId, createdBy: userId })),
        });
      }
      if (replacements.length > 0) await createReplacements(tx, file.id, replacements, userId);
      return file;
    });

    return NextResponse.json({ data: created }, { status: 201 });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ message: "Internal Server Error" }, { status: 500 });
  }
}
