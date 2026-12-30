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
    let renamed = 0;
    const report: string[] = []; // alasan org user tidak masuk / berubah — ditampilkan di halaman (2026-12-30)
    const norm = (t: string) => t.trim().replace(/\s+/g, " ").toUpperCase();

    for (const [id, name] of orgMap) {
      const existing = await db.organization.findFirst({ where: { id } });
      if (existing) {
        // Org yang pernah ter-soft-delete (mis. semua karyawannya sempat resign, atau dihapus manual) tapi
        // sekarang punya karyawan aktif lagi → dipulihkan (2026-12-30). Dulu dianggap "sudah ada" lalu
        // dilewati selamanya padahal tidak tampil di daftar.
        if (existing.deletedAt) {
          await db.organization.update({ where: { id }, data: { deletedAt: null, parentOrganizationId: null, name, syncedAt: new Date() } });
          restored++;
        } else {
          // Org yang dipakai langsung oleh karyawan menjadi Departemen (parent) — kalau sebelumnya berada di
          // bawah parent lain (sub), ia dikeluarkan dari sub (2026-12-30, permintaan user). ID sama tapi nama
          // beda → nama di master diganti mengikuti nama di profil karyawan.
          const rename = norm(existing.name) !== norm(name);
          const detach = !!existing.parentOrganizationId;
          if (rename || detach) {
            await db.organization.update({
              where: { id },
              data: { syncedAt: new Date(), ...(detach ? { parentOrganizationId: null } : {}), ...(rename ? { name } : {}) },
            });
            if (detach) unparented++;
            if (rename) {
              renamed++;
              if (report.length < 20) report.push(`ID ${id}: nama diganti dari "${existing.name}" menjadi "${name}"`);
            }
          } else {
            skipped++;
          }
        }
        continue;
      }

      await db.organization.create({
        data: { id, name, source: "user_sync", syncedAt: new Date() },
      });
      created++;
    }

    const removed = await removeResignedOrgs();
    if (removed.length > 0) {
      const names = await db.organization.findMany({ where: { id: { in: removed } }, select: { name: true } });
      report.push(`Org dihapus karena semua karyawannya resign/nonaktif: ${names.map((n) => n.name).join(", ")}`);
    }

    // Org yang disebut di profil user tapi tidak ikut tersync, dikelompokkan per nama:
    const everyone = await db.user.findMany({ where: { organizationName: { not: null } }, select: { organizationId: true, organizationName: true, status: true, resignDate: true } });
    const groups = new Map<string, { label: string; eligible: number; noId: number; resigned: number; inactive: number }>();
    for (const u of everyone) {
      const key = norm(u.organizationName!);
      const g = groups.get(key) ?? { label: u.organizationName!.trim(), eligible: 0, noId: 0, resigned: 0, inactive: 0 };
      if (u.status !== "active") g.inactive++;
      else if (u.resignDate) g.resigned++;
      else if (!u.organizationId) g.noId++;
      else g.eligible++;
      groups.set(key, g);
    }
    for (const g of groups.values()) {
      if (g.eligible > 0 || report.length >= 20) continue;
      const why = [g.noId && `${g.noId} karyawan aktif tanpa Organization ID`, g.resigned && `${g.resigned} karyawan punya tanggal resign`, g.inactive && `${g.inactive} karyawan nonaktif`].filter(Boolean).join(", ");
      report.push(`"${g.label}" tidak dibuat: ${why}`);
    }

    const msg = `${created} org ditambahkan, ${skipped} sudah ada` + (restored ? `, ${restored} org dipulihkan (sebelumnya terhapus)` : "") + (unparented ? `, ${unparented} org dikeluarkan dari sub (jadi parent)` : "") + (renamed ? `, ${renamed} org diganti namanya` : "") + (removed.length ? `, ${removed.length} org dihapus (semua karyawannya resign)` : "");
    return NextResponse.json({ message: msg, created, skipped, restored, unparented, renamed, removed: removed.length, report });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ message: "Internal Server Error" }, { status: 500 });
  }
}
