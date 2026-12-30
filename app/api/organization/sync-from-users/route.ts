import { NextResponse } from "next/server";
import { requireSession, unauthorized, forbidden } from "@/lib/api-auth";
import { hasPortalModuleAccess, PORTAL_MODULE } from "@/lib/module-permission";
import db from "@/lib/db/db";
import { removeResignedOrgs } from "@/lib/org-cleanup";

export async function POST() {
  try {
    const session = await requireSession();
    if (!session?.user?.id) return unauthorized();
    if (!(await hasPortalModuleAccess(session.user.id, [PORTAL_MODULE.organization]))) return forbidden();

    // Hanya karyawan yang resign date-nya KOSONG (2026-11-05) — organisasi dari karyawan yang
    // sudah/akan resign tidak ikut dibuat.
    const users = await db.user.findMany({
      where: { status: "active", resignDate: null, organizationId: { not: null } },
      select: { organizationId: true, organizationName: true },
    });

    const orgMap = new Map<string, string>();
    for (const u of users) {
      if (u.organizationId && u.organizationName) orgMap.set(u.organizationId, u.organizationName);
    }

    let created = 0;
    let skipped = 0;
    let restored = 0;
    let unparented = 0;

    for (const [id, name] of orgMap) {
      const existing = await db.organization.findFirst({ where: { id } });
      if (existing) {
        // Org yang pernah ter-soft-delete (mis. semua karyawannya sempat resign, atau dihapus manual) tapi
        // sekarang punya karyawan aktif lagi → dipulihkan (2026-12-30). Dulu dianggap "sudah ada" lalu
        // dilewati selamanya padahal tidak tampil di daftar.
        if (existing.deletedAt) {
          await db.organization.update({ where: { id }, data: { deletedAt: null, parentOrganizationId: null, name, syncedAt: new Date() } });
          restored++;
        } else if (existing.parentOrganizationId) {
          // Org yang dipakai langsung oleh karyawan menjadi Departemen (parent) — kalau sebelumnya berada di
          // bawah parent lain (sub), ia dikeluarkan dari sub (2026-12-30, permintaan user).
          await db.organization.update({ where: { id }, data: { parentOrganizationId: null, syncedAt: new Date() } });
          unparented++;
        } else {
          skipped++;
        }
        continue;
      }

      await db.organization.create({
        data: { id, name, source: "user_sync", syncedAt: new Date() },
      });
      created++;
    }

    const removed = await removeResignedOrgs();

    const msg = `${created} org ditambahkan, ${skipped} sudah ada` + (restored ? `, ${restored} org dipulihkan (sebelumnya terhapus)` : "") + (unparented ? `, ${unparented} org dikeluarkan dari sub (jadi parent)` : "") + (removed.length ? `, ${removed.length} org dihapus (semua karyawannya resign)` : "");
    return NextResponse.json({ message: msg, created, skipped, restored, unparented, removed: removed.length });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ message: "Internal Server Error" }, { status: 500 });
  }
}
