-- Reset nomor urut per tahun (IM) + tahun/urutan nomor di file untuk filter & sort (2026-12-18).
-- Hanya menambah kolom — default false/null, data & counter existing tidak berubah.
ALTER TABLE "EDocNumberFormat" ADD COLUMN "resetYearly" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "EDocFile" ADD COLUMN "numberYear" INTEGER, ADD COLUMN "numberSeq" INTEGER;
CREATE INDEX "EDocFile_numberYear_numberSeq_idx" ON "EDocFile"("numberYear", "numberSeq");
