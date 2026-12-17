import db from "@/lib/db/db";
import { getEDocFolderBreadcrumb } from "@/lib/edoc";

// Info Blast di sisi folder ASAL file (2026-12-17) — supaya uploader/approver tahu file ini
// sudah di-blast ke folder mana, atau belum sama sekali. Beda dengan flag `isBlasted` (penanda
// di folder TUJUAN). Nama folder tujuan hanya untuk superadmin/Document Approver/uploader —
// folder Blast boleh dipilih bebas tanpa cek akses, jadi namanya tidak dibuka ke semua orang.
export type BlastInfo = {
  /** Jumlah folder tujuan Blast. */
  count: number;
  /** Nama + path folder tujuan; hanya terisi untuk user yang berhak (lihat di atas). */
  targets: { id: string; name: string; path: string }[] | null;
  /** Perlu ditandai "Belum di-blast": kategori IM, status RELEASE, belum ada Blast, dan user berhak tahu. */
  notBlasted: boolean;
};

type FileLite = { id: string; status: string; uploadedBy: string; category: { code: string } | null };

export async function getBlastInfoForFiles(
  files: FileLite[],
  viewer: { userId: string; privileged: boolean },
): Promise<Map<string, BlastInfo>> {
  const result = new Map<string, BlastInfo>();
  if (files.length === 0) return result;

  const links = await db.eDocFileBlastFolder.findMany({
    where: { fileId: { in: files.map((f) => f.id) } },
    select: { fileId: true, folder: { select: { id: true, name: true } } },
    orderBy: { createdAt: "asc" },
  });
  const byFile = new Map<string, { id: string; name: string }[]>();
  for (const l of links) {
    const arr = byFile.get(l.fileId) ?? [];
    arr.push(l.folder);
    byFile.set(l.fileId, arr);
  }

  // Path folder (breadcrumb) hanya dihitung untuk folder tujuan yang berbeda & hanya bila ada
  // file yang boleh dilihat namanya — jumlahnya kecil.
  const pathCache = new Map<string, string>();
  const pathOf = async (folderId: string, fallback: string) => {
    if (!pathCache.has(folderId)) {
      const crumbs = await getEDocFolderBreadcrumb(folderId).catch(() => []);
      pathCache.set(folderId, crumbs.length ? crumbs.map((c) => c.name).join(" / ") : fallback);
    }
    return pathCache.get(folderId)!;
  };

  for (const f of files) {
    const mayKnow = viewer.privileged || f.uploadedBy === viewer.userId;
    const folders = byFile.get(f.id) ?? [];
    const targets = mayKnow
      ? await Promise.all(folders.map(async (x) => ({ id: x.id, name: x.name, path: await pathOf(x.id, x.name) })))
      : null;
    result.set(f.id, {
      count: folders.length,
      targets,
      notBlasted: mayKnow && f.category?.code === "IM" && f.status === "RELEASE" && folders.length === 0,
    });
  }
  return result;
}
