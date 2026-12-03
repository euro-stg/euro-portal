-- Sembunyikan icon module (app) dari Dashboard (2026-12-03)
ALTER TABLE "Module" ADD COLUMN "hideFromLauncher" BOOLEAN NOT NULL DEFAULT false;
