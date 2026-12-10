import test from "node:test";
import assert from "node:assert/strict";
import {
  STAGE_KEYS, buildProjectContext, compactEvidence,
  assessStageQuality, trimChatHistory, getStageRequest,
} from "../src/lib/context-engine.ts";

test("stage index and feature stages remain stable", () => {
  assert.deepEqual(STAGE_KEYS, ["brand", "prd", "srs", "sdd", "ux", "tasks"]);
  assert.match(getStageRequest(1, "Aplikasi catatan"), /F-001/);
  assert.throws(() => getStageRequest(6, "invalid"), /Tahap tidak valid/);
});

test("context includes only earlier stages, never future stage drafts", () => {
  const context = buildProjectContext({
    stage: 2, appName: "Atlas", idea: "Catatan tim",
    summaries: {
      brand: "## Brand\nNama aplikasi Atlas",
      prd: "## PRD\nF-001 Kolaborasi catatan.",
      srs: "RAHASIA STAGE BERIKUTNYA",
      tasks: "JANGAN MASUKKAN INI",
    },
  });
  assert.match(context, /Atlas/);
  assert.match(context, /F-001/);
  assert.doesNotMatch(context, /RAHASIA STAGE BERIKUTNYA|JANGAN MASUKKAN INI/);
});

test("long project evidence uses a bounded context budget", () => {
  const longText = Array.from({length: 250}, (_, i) => "F-001 Data penting nomor " + i + " dengan deskripsi tambahan.").join("\n");
  const context = buildProjectContext({
    stage: 4, idea: "Manajemen data",
    summaries: {prd: longText, srs: longText, sdd: longText},
    maxChars: 2800,
  });
  assert.ok(context.length <= 2800, context.length);
  assert.ok(compactEvidence(longText, 500).length <= 500);
});

test("quality check detects missing cross-stage feature references", () => {
  const draft = "## System Design\n" +
    "Arsitektur dan tech stack. Database dan schema relasi. " +
    "API endpoint dan keamanan security monitoring. ".repeat(20);
  const reference = {prd: "## Fitur\nF-001: Login\nF-002: Pencarian"};
  const missing = assessStageQuality(3, draft, reference);
  const withIds = assessStageQuality(3, draft + "\nF-001", reference);
  assert.equal(missing.needsRepair, true);
  assert.ok(missing.missing.some((reason) => reason.includes("rujukan ID")));
  assert.ok(withIds.score > missing.score);
});

test("chat history is capped and preserves newest user message", () => {
  const history = Array.from({length: 40}, (_, i) => ({
    role: i % 2 ? "assistant" : "user", content: "turn " + i + " " + "x".repeat(500),
  }));
  const trimmed = trimChatHistory(history, 2200, 18);
  assert.ok(trimmed.length <= 18);
  assert.equal(trimmed.at(-1).content, history.at(-1).content);
  assert.ok(trimmed.reduce((total, item) => total + item.content.length, 0) <= 2200);
});
