import { NextResponse } from "next/server";
import { requireSession, unauthorized } from "@/lib/api-auth";
import { parseFeedbackImport } from "@/lib/edoc";

// Baca Excel soal Feedback TANPA menyimpan apa pun — dipakai form upload dokumen (2026-11-30),
// saat file/Feedback-nya belum ada. Hasilnya dikirim balik ke form lalu ikut tersimpan bersama upload.
export async function POST(request: Request) {
  try {
    if (!(await requireSession())) return unauthorized();
    const file = (await request.formData()).get("file") as File | null;
    if (!file) return NextResponse.json({ message: "File Excel wajib diupload" }, { status: 400 });
    try {
      return NextResponse.json({ questions: parseFeedbackImport(await file.arrayBuffer()) });
    } catch (e) {
      return NextResponse.json({ message: e instanceof Error ? e.message : "Gagal membaca file" }, { status: 400 });
    }
  } catch (err) {
    console.error(err);
    return NextResponse.json({ message: "Internal Server Error" }, { status: 500 });
  }
}
