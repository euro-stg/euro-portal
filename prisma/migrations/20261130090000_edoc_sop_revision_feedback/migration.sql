-- Nomor revisi dokumen (SOP) & Feedback wajib (2026-11-30)
ALTER TABLE "EDocFile" ADD COLUMN "revisionNo" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "EDocFeedback" ADD COLUMN "mandatory" BOOLEAN NOT NULL DEFAULT false;
