import { NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { unauthorized } from "@/lib/api-auth";
import { canManageFeedback } from "@/lib/edoc";
import { getFeedbackAudience } from "@/lib/edoc-feedback";

// Keterserapan Feedback (2026-11-30): jumlah penerima blast vs yang sudah mengisi. Uploader/superadmin saja.
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth();
    if (!session?.user?.id) return unauthorized();
    const { id } = await params;
    const { allowed } = await canManageFeedback(session.user.id, id);
    if (!allowed) return NextResponse.json({ message: "Forbidden" }, { status: 403 });
    const a = await getFeedbackAudience(id);
    if (!a) return NextResponse.json({ message: "Feedback tidak ditemukan" }, { status: 404 });
    return NextResponse.json({ recipients: a.recipients, responded: a.responded, pending: a.recipients - a.responded, totalResponses: a.totalResponses });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ message: "Internal Server Error" }, { status: 500 });
  }
}
