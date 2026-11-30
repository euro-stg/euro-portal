import { NextResponse } from "next/server";
import { requireSession, unauthorized } from "@/lib/api-auth";
import { generateFeedbackTemplate } from "@/lib/edoc";

// Template Excel soal Feedback untuk form upload (belum ada Feedback/ID-nya).
export async function GET() {
  try {
    if (!(await requireSession())) return unauthorized();
    return new NextResponse(new Uint8Array(generateFeedbackTemplate()), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": "attachment; filename=template-soal-feedback.xlsx",
      },
    });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ message: "Internal Server Error" }, { status: 500 });
  }
}
