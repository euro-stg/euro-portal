import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { unauthorized } from "@/lib/api-auth";
import { isSuperadmin } from "@/lib/edoc";
import { backfillNumberParts } from "@/lib/edoc-number-yearly";

// Isi tahun & nomor urut (numberYear/numberSeq) file lama dari documentNumber-nya (2026-12-18) —
// dasar filter tahun & sort counter di list. dryRun=true (default) hanya menghitung.
export async function POST(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) return unauthorized();
    if (!(await isSuperadmin(session.user.id))) return NextResponse.json({ message: "Forbidden" }, { status: 403 });
    const body = await request.json().catch(() => ({}));
    const dryRun = (body as { dryRun?: boolean }).dryRun !== false;
    const result = await backfillNumberParts({ dryRun });
    return NextResponse.json({ data: { ...result, dryRun } });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ message: "Internal Server Error" }, { status: 500 });
  }
}
