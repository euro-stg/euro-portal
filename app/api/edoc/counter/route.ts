import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { unauthorized } from "@/lib/api-auth";
import db from "@/lib/db/db";
import { isSuperadmin } from "@/lib/edoc";
import { validateYearlySeq, yearlyCounterKey } from "@/lib/edoc-number-yearly";

// "Master Number" — admin bisa lihat & koreksi nilai counter terakhir langsung, supaya
// production bisa disesuaikan kapan pun ke kondisi berjalan (lihat catatan desain).
export async function GET() {
  try {
    const session = await auth();
    if (!session?.user?.id) return unauthorized();
    if (!(await isSuperadmin(session.user.id))) return NextResponse.json({ message: "Forbidden" }, { status: 403 });

    const [counters, yearlyFormats] = await Promise.all([
      db.eDocNumberSequenceCounter.findMany({ orderBy: [{ scope: "asc" }, { key: "asc" }] }),
      db.eDocNumberFormat.findMany({ where: { resetYearly: true, type: "DOCUMENT_NUMBER" }, select: { categoryId: true, category: { select: { code: true } } } }),
    ]);
    // Kategori dengan reset tahunan — UI memakainya untuk label counter ("IM · 2026") & form Nomor Awal.
    const yearlyCategories = yearlyFormats.map((f) => ({ id: f.categoryId, code: f.category.code }));
    return NextResponse.json({ data: counters, yearlyCategories });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ message: "Internal Server Error" }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) return unauthorized();
    if (!(await isSuperadmin(session.user.id))) return NextResponse.json({ message: "Forbidden" }, { status: 403 });

    const body = await request.json().catch(() => ({}));
    const { scope, key, seq } = body as { scope?: string; key?: string; seq?: number };
    if (!scope || !key || typeof seq !== "number" || seq < 0) {
      return NextResponse.json({ message: "scope, key, dan seq (angka >= 0) wajib diisi" }, { status: 400 });
    }

    // Counter tahunan ("<categoryId>:<tahun>") tidak boleh dikoreksi ke bawah nomor yang sudah terbit.
    const ym = /^(.+):(\d{4})$/.exec(key);
    if (scope === "PER_CATEGORY" && ym) {
      const yearly = await db.eDocNumberFormat.findFirst({ where: { categoryId: ym[1], type: "DOCUMENT_NUMBER", resetYearly: true }, select: { id: true } });
      if (yearly) {
        const err = await validateYearlySeq(ym[1], Number(ym[2]), seq);
        if (err) return NextResponse.json({ message: err }, { status: 400 });
      }
    }

    const counter = await db.eDocNumberSequenceCounter.upsert({
      where: { scope_key: { scope, key } },
      create: { scope, key, seq },
      update: { seq },
    });
    return NextResponse.json({ data: counter });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ message: "Internal Server Error" }, { status: 500 });
  }
}

// Nomor Awal per tahun (2026-12-18) — khusus kategori dengan reset tahunan. startNumber = nomor
// yang akan terbit BERIKUTNYA (mis. 998 → file berikutnya bernomor 998). Divalidasi terhadap nomor
// yang sudah terbit & counter berjalan tahun itu supaya tidak ada nomor ganda.
export async function POST(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) return unauthorized();
    if (!(await isSuperadmin(session.user.id))) return NextResponse.json({ message: "Forbidden" }, { status: 403 });

    const body = await request.json().catch(() => ({}));
    const { categoryId, year, startNumber } = body as { categoryId?: string; year?: number; startNumber?: number };
    if (!categoryId || !Number.isInteger(year) || (year as number) < 2000 || (year as number) > 2100 || !Number.isInteger(startNumber) || (startNumber as number) < 1) {
      return NextResponse.json({ message: "categoryId, tahun (2000–2100), dan nomor awal (bilangan bulat >= 1) wajib diisi" }, { status: 400 });
    }
    const yearly = await db.eDocNumberFormat.findFirst({ where: { categoryId, type: "DOCUMENT_NUMBER", resetYearly: true }, select: { id: true } });
    if (!yearly) return NextResponse.json({ message: "Category ini belum memakai reset nomor per tahun" }, { status: 400 });

    const seq = (startNumber as number) - 1;
    const err = await validateYearlySeq(categoryId, year as number, seq);
    if (err) return NextResponse.json({ message: err }, { status: 400 });

    const counter = await db.eDocNumberSequenceCounter.upsert({
      where: { scope_key: { scope: "PER_CATEGORY", key: yearlyCounterKey(categoryId, year as number) } },
      create: { scope: "PER_CATEGORY", key: yearlyCounterKey(categoryId, year as number), seq },
      update: { seq },
    });
    return NextResponse.json({ data: counter });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ message: "Internal Server Error" }, { status: 500 });
  }
}
