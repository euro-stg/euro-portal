// Salin aset pdf.js (decoder WASM JBIG2/JPX, ICC, font standar, cMap) dari node_modules ke
// public/pdfjs supaya viewer E Document bisa memuatnya (2026-12-21). Tanpa aset ini halaman PDF
// hasil scan (gambar JBIG2/JPEG2000) tampil KOSONG di viewer, walau download-nya normal.
// Dijalankan otomatis oleh predev/prebuild; versi aset selalu sama dengan pdfjs-dist terpasang.
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules", "pdfjs-dist");
const dest = join(root, "public", "pdfjs");

if (!existsSync(src)) {
  console.warn("[pdfjs-assets] node_modules/pdfjs-dist tidak ada — dilewati");
  process.exit(0);
}
rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
for (const dir of ["wasm", "iccs", "standard_fonts", "cmaps"]) {
  cpSync(join(src, dir), join(dest, dir), { recursive: true });
}
console.log("[pdfjs-assets] disalin ke public/pdfjs");
