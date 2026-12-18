import db from "@/lib/db/db";

// Reset nomor urut per tahun (2026-12-18) — khusus Category IM. Lihat EDocNumberFormat.resetYearly.
// File ini TIDAK boleh meng-import "@/lib/edoc" (dipakai oleh generateEDocNumber di sana).

/** Tahun/bulan menurut WIB (UTC+7) — pergantian tahun tidak meleset karena zona waktu server. */
export function wibYearMonth(d: Date): { year: number; month: number } {
  const w = new Date(d.getTime() + 7 * 3600 * 1000);
  return { year: w.getUTCFullYear(), month: w.getUTCMonth() + 1 };
}

/** Kunci counter tahunan, mis. "<categoryId>:2026" (scope tetap PER_CATEGORY). */
export const yearlyCounterKey = (categoryId: string, year: number) => `${categoryId}:${year}`;

type SegLite = { segmentType: string; literalValue: string | null; separatorAfter: string };

const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Membaca tahun & nomor urut dari documentNumber memakai segmen Number Format-nya. Segmen selain
 * SEQUENCE/YEAR dicocokkan longgar (teks apa pun) — cukup untuk mengambil dua nilai itu.
 * Return null di bagian yang tidak ada segmennya atau nomornya tidak cocok dengan format.
 */
export function extractNumberParts(documentNumber: string | null, segments: SegLite[]): { year: number | null; seq: number | null } {
  if (!documentNumber) return { year: null, seq: null };
  const groups: ("seq" | "year")[] = [];
  let pattern = "";
  segments.forEach((seg, i) => {
    switch (seg.segmentType) {
      case "SEQUENCE": pattern += "(\\d+)"; groups.push("seq"); break;
      case "YEAR": pattern += "(\\d{4})"; groups.push("year"); break;
      case "LITERAL_TEXT": pattern += esc(seg.literalValue ?? ""); break;
      case "MONTH_ROMAN": pattern += "(?:I|II|III|IV|V|VI|VII|VIII|IX|X|XI|XII)"; break;
      case "REVISION": pattern += "R\\.\\d+"; break;
      default: pattern += ".*?";
    }
    if (i < segments.length - 1) pattern += esc(seg.separatorAfter);
  });
  const m = new RegExp(`^${pattern}$`).exec(documentNumber.trim());
  if (!m) return { year: null, seq: null };
  let year: number | null = null;
  let seq: number | null = null;
  groups.forEach((g, i) => {
    const n = Number(m[i + 1]);
    if (g === "seq") seq = n; else year = n;
  });
  return { year, seq };
}

/**
 * Pembaca cadangan (khusus IM) untuk nomor yang tidak cocok Number Format sekarang — mis. nomor lama /
 * hasil Bulk Import tanpa awalan "No." ("486/Euromedica/IM/BUS/VII/2026"). Tahun = angka 4 digit 20xx
 * TERAKHIR yang berdiri sendiri; nomor urut = angka pertama yang bukan tahun itu. Hanya dipakai untuk
 * filter tahun / urutan tampilan — tidak pernah menentukan nomor yang diterbitkan.
 */
export function extractNumberPartsLoose(documentNumber: string | null): { year: number | null; seq: number | null } {
  if (!documentNumber) return { year: null, seq: null };
  const runs = [...documentNumber.matchAll(/\d+/g)].map((m) => ({ text: m[0], index: m.index ?? 0 }));
  const yearRun = [...runs].reverse().find((r) => /^20\d{2}$/.test(r.text));
  const seqRun = runs.find((r) => r !== yearRun);
  return { year: yearRun ? Number(yearRun.text) : null, seq: seqRun ? Number(seqRun.text) : null };
}

/** Parts untuk nomor dokumen sebuah file, berdasarkan Number Format DOCUMENT_NUMBER kategorinya. */
export async function numberPartsFor(categoryId: string, documentNumber: string | null): Promise<{ numberYear: number | null; numberSeq: number | null }> {
  if (!documentNumber) return { numberYear: null, numberSeq: null };
  const format = await db.eDocNumberFormat.findUnique({
    where: { categoryId_type: { categoryId, type: "DOCUMENT_NUMBER" } },
    include: { segments: { orderBy: { order: "asc" } } },
  });
  let p = format ? extractNumberParts(documentNumber, format.segments) : { year: null as number | null, seq: null as number | null };
  if (p.year === null && p.seq === null) {
    const cat = await db.eDocCategory.findUnique({ where: { id: categoryId }, select: { code: true } });
    if (cat?.code === "IM") p = extractNumberPartsLoose(documentNumber);
  }
  return { numberYear: p.year, numberSeq: p.seq };
}

/** Nomor urut tertinggi yang sudah terbit di kategori+tahun (termasuk file yang sudah dihapus — nomornya tetap terpakai). */
export async function maxIssuedSeq(categoryId: string, year: number): Promise<number> {
  const r = await db.eDocFile.aggregate({ where: { categoryId, numberYear: year }, _max: { numberSeq: true } });
  return r._max.numberSeq ?? 0;
}

/**
 * Validasi saat nomor awal / counter tahunan di-set: nomor berikutnya (seq+1) harus lebih besar dari
 * nomor tertinggi yang SUDAH TERBIT di tahun itu. Counter boleh dikoreksi turun selama belum menabrak
 * nomor terbit (mis. salah ketik nomor awal sebelum ada file yang di-approve).
 * Return pesan error, atau null kalau aman.
 */
export async function validateYearlySeq(categoryId: string, year: number, newSeq: number): Promise<string | null> {
  const issued = await maxIssuedSeq(categoryId, year);
  if (newSeq < issued) {
    return `Tidak bisa: tahun ${year} sudah ada nomor terbit sampai ${issued}. Nomor berikutnya minimal ${issued + 1}.`;
  }
  return null;
}

/**
 * Isi numberYear/numberSeq file yang sudah punya documentNumber tapi belum terisi. Aman dijalankan
 * berulang; dryRun=true hanya menghitung. File yang nomornya tidak cocok format dibiarkan null.
 */
export async function backfillNumberParts(opts: { categoryId?: string; dryRun: boolean }) {
  const files = await db.eDocFile.findMany({
    where: { documentNumber: { not: null }, numberYear: null, numberSeq: null, ...(opts.categoryId ? { categoryId: opts.categoryId } : {}) },
    select: { id: true, categoryId: true, documentNumber: true },
  });
  const [formats, cats] = await Promise.all([
    db.eDocNumberFormat.findMany({ where: { type: "DOCUMENT_NUMBER" }, include: { segments: { orderBy: { order: "asc" } } } }),
    db.eDocCategory.findMany({ select: { id: true, code: true } }),
  ]);
  const fmtBy = new Map(formats.map((f) => [f.categoryId, f]));
  const codeBy = new Map(cats.map((c) => [c.id, c.code]));
  let matched = 0, matchedLoose = 0;
  const unmatched: string[] = [];
  const byCategory: Record<string, { scanned: number; matched: number; unmatched: number }> = {};
  for (const f of files) {
    const code = codeBy.get(f.categoryId) ?? "?";
    const row = (byCategory[code] ??= { scanned: 0, matched: 0, unmatched: 0 });
    row.scanned++;
    const fmt = fmtBy.get(f.categoryId);
    let p = fmt ? extractNumberParts(f.documentNumber, fmt.segments) : { year: null as number | null, seq: null as number | null };
    let loose = false;
    if (p.year === null && p.seq === null && code === "IM") { p = extractNumberPartsLoose(f.documentNumber); loose = true; }
    if (p.year === null && p.seq === null) { row.unmatched++; if (unmatched.length < 10) unmatched.push(`[${code}] ${f.documentNumber}`); continue; }
    row.matched++; matched++; if (loose) matchedLoose++;
    if (!opts.dryRun) await db.eDocFile.update({ where: { id: f.id }, data: { numberYear: p.year, numberSeq: p.seq } });
  }
  return { scanned: files.length, matched, matchedLoose, unmatched: files.length - matched, unmatchedSamples: unmatched, byCategory };
}
