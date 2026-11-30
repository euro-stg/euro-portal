import { NextResponse } from "next/server";
import { requireSession, unauthorized } from "@/lib/api-auth";
import { getPendingMandatoryFeedback } from "@/lib/edoc-feedback";

// Feedback SOP wajib yang belum diisi user yang login (untuk banner di halaman E Document).
export async function GET() {
  try {
    const session = await requireSession();
    if (!session?.user?.id) return unauthorized();
    return NextResponse.json({ data: await getPendingMandatoryFeedback(session.user.id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ message: "Internal Server Error" }, { status: 500 });
  }
}
