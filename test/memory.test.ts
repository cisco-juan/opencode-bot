import { test } from "node:test";
import assert from "node:assert/strict";

import {
  MEMORY_DIGEST_HEADER,
  MEMORY_MAX_CONTENT,
  MEMORY_MAX_SUMMARY,
  buildMemoryDigest,
  deriveObservationTitle,
  deriveSummaryTitle,
  hashObservation,
  makeObservationId,
  memorySaveState,
  normalizeObservation,
  previewContentAround,
  pruneObservations,
  sanitizeCompactionSummary,
  searchMemory,
  stripInflection,
  stripPrivate,
  tokenizeQuery,
  truncateUtf8,
} from "../src/bot/memory.ts";
import type { MemoryObservation } from "../src/bot/types.ts";

let counter = 0;
function obs(overrides: Partial<MemoryObservation> = {}): MemoryObservation {
  counter += 1;
  const base: MemoryObservation = {
    id: `mem_${counter}`,
    scope: "bot",
    kind: "note",
    title: `Title ${counter}`,
    content: `Content ${counter}`,
    createdAt: 1_000,
    updatedAt: 1_000,
    revision: 1,
    duplicates: 0,
    hash: hashObservation("note", `Title ${counter}`, `Content ${counter}`),
    ...overrides,
  };
  return base;
}

// ----- sanitization & hashing ----------------------------------------------

test("stripPrivate redacts private blocks safely", () => {
  assert.equal(stripPrivate("keep <private>secret</private> rest"), "keep [redacted] rest");
  assert.equal(stripPrivate("a <PRIVATE>one</PRIVATE> b <private>two\nlines</private> c"), "a [redacted] b [redacted] c");
  assert.equal(stripPrivate("before <private>unclosed secret"), "before [redacted]");
  assert.equal(stripPrivate("stray </private> tag"), "stray  tag");
  assert.equal(stripPrivate("plain text"), "plain text");
  assert.equal(stripPrivate(undefined as unknown as string), "");
});

test("sanitizeCompactionSummary drops Engram boilerplate and private blocks", () => {
  const raw = [
    "FIRST ACTION REQUIRED: call mem_session_summary with the session summary before stopping.",
    "## Memory Protocol (Engram)",
    "Before responding, call `mem_context` to load project memory.",
    "- Call mem_save to persist durable learnings.",
    "Engram tools available: mem_search, mem_get_observation.",
    "Save nudge: call mem_save now.",
    "",
    "## Deploy notes",
    "We moved the deploy to Coolify on Friday.",
    "Token is <private>sk-secret</private> and must stay private.",
    "",
    "",
    "",
    "Follow-up: monitor the first rollout.",
  ].join("\n");
  const cleaned = sanitizeCompactionSummary(raw);
  assert.equal(
    cleaned,
    [
      "## Deploy notes",
      "We moved the deploy to Coolify on Friday.",
      "Token is [redacted] and must stay private.",
      "",
      "Follow-up: monitor the first rollout.",
    ].join("\n"),
  );
  assert.doesNotMatch(cleaned, /FIRST ACTION REQUIRED|mem_save|mem_context|Memory Protocol|Engram/);
  assert.equal(sanitizeCompactionSummary("   \n  "), "");
  assert.equal(sanitizeCompactionSummary("FIRST ACTION REQUIRED: mem_session_summary"), "");
  assert.equal(sanitizeCompactionSummary(undefined as unknown as string), "");
});

test("hashObservation is deterministic and sensitive to kind, title and content", () => {
  const a = hashObservation("note", "Title", "Body");
  assert.equal(a, hashObservation("note", "Title", "Body"));
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.notEqual(a, hashObservation("fact", "Title", "Body"));
  assert.notEqual(a, hashObservation("note", "Other", "Body"));
  assert.notEqual(a, hashObservation("note", "Title", "Other"));
});

test("makeObservationId produces unique mem_ ids", () => {
  const ids = new Set<string>();
  for (let index = 0; index < 50; index += 1) {
    const id = makeObservationId(1_700_000_000_000);
    assert.match(id, /^mem_[a-z0-9]+$/);
    ids.add(id);
  }
  assert.equal(ids.size, 50);
});

test("titles are derived from headings, first lines or date fallbacks", () => {
  assert.equal(deriveObservationTitle("\n  First line of the note  \nsecond"), "First line of the note");
  assert.equal(deriveObservationTitle("x".repeat(100)).length, 60);
  assert.equal(deriveObservationTitle("   "), "Untitled memory");

  const now = Date.UTC(2026, 11, 20, 12, 0, 0);
  assert.equal(deriveSummaryTitle("## Sprint recap\nDetails", "Muse", now), "Sprint recap");
  assert.equal(deriveSummaryTitle("Deploy went fine and rollback was tested.", "Muse", now), "Deploy went fine and rollback was tested.");
  assert.equal(deriveSummaryTitle("FIRST ACTION REQUIRED: mem_session_summary", "Muse", now), "Chat summary — Muse — 2026-12-20");
  assert.equal(deriveSummaryTitle("", "Muse", now), "Chat summary — Muse — 2026-12-20");
  // Boilerplate heading is skipped and the first meaningful line is used.
  assert.equal(deriveSummaryTitle("## Memory Protocol (Engram)\nReal summary line", "Muse", now), "Real summary line");
});

test("normalizeObservation caps sizes and preserves extensible fields", () => {
  const long = normalizeObservation({
    id: "mem_long",
    kind: "summary",
    scope: "shared",
    title: "t".repeat(300),
    content: "c".repeat(MEMORY_MAX_SUMMARY + 500),
    topicKey: "k".repeat(300),
    createdAt: 5,
    updatedAt: 6,
    revision: 3,
    duplicates: 2,
    pinned: true,
    source: { type: "engram", sessionID: "ses_1" },
    external: { backend: "engram", project: "p", observationId: 9 },
  });
  assert.ok(long);
  assert.equal(long.title.length, 120);
  assert.equal(long.content.length, MEMORY_MAX_SUMMARY);
  assert.equal(long.topicKey?.length, 120);
  assert.equal(long.scope, "shared");
  assert.equal(long.pinned, true);
  assert.equal(long.source?.type, "engram");
  assert.deepEqual(long.external, { backend: "engram", project: "p", observationId: 9 });

  const note = normalizeObservation({ id: "mem_note", content: "x".repeat(MEMORY_MAX_CONTENT + 10) });
  assert.equal(note?.content.length, MEMORY_MAX_CONTENT);
});

test("memorySaveState derives created/updated/duplicate from the observation", () => {
  assert.equal(memorySaveState(obs({ revision: 1, duplicates: 0 })), "created");
  assert.equal(memorySaveState(obs({ revision: 1, duplicates: 2 })), "duplicate");
  assert.equal(memorySaveState(obs({ revision: 2, duplicates: 0 })), "updated");
});

// ----- tokenizer & search ---------------------------------------------------

test("tokenizeQuery strips diacritics, punctuation and ES/EN stopwords", () => {
  assert.deepEqual(tokenizeQuery("El despliegue con la configuración de producción"), [
    "despliegue",
    "configuracion",
    "produccion",
  ]);
  assert.deepEqual(tokenizeQuery("The deploy for the app with pnpm"), ["deploy", "app", "pnpm"]);
  assert.deepEqual(tokenizeQuery("¿Cómo está la migración? ¡Rápido!"), ["migracion", "rapido"]);
  assert.deepEqual(tokenizeQuery("y o u de la el"), []);
  assert.deepEqual(tokenizeQuery(""), []);
  assert.equal(stripInflection("colores"), "color");
  assert.equal(stripInflection("testing"), "test");
  assert.equal(stripInflection("deployed"), "deploy");
});

test("searchMemory weights title > topicKey > content", () => {
  const now = 1_000_000;
  const titleHit = obs({ title: "Deploy checklist", content: "unrelated", updatedAt: 1_000 });
  const topicHit = obs({ title: "Notes", topicKey: "deploy/checklist", content: "unrelated", updatedAt: 1_000 });
  const contentHit = obs({ title: "Notes", content: "how to deploy the service", updatedAt: 1_000 });
  const results = searchMemory({ bot: [contentHit, topicHit, titleHit], shared: [], query: "deploy", now });
  assert.deepEqual(
    results.map((r) => r.id),
    [titleHit.id, topicHit.id, contentHit.id],
  );
  assert.ok(results[0].score > results[1].score);
  assert.ok(results[1].score > results[2].score);
  assert.equal(results[0].title, "Deploy checklist");
});

test("searchMemory prefers all-terms (AND) matches and falls back to OR", () => {
  const now = 1_000_000;
  const both = obs({ title: "Deploy with pnpm", content: "deploy pnpm", updatedAt: 1_000 });
  const onlyOne = obs({ title: "Deploy deploy deploy", content: "deploy deploy deploy deploy", updatedAt: 1_000 });
  const andResults = searchMemory({ bot: [onlyOne, both], shared: [], query: "deploy pnpm", now });
  assert.deepEqual(andResults.map((r) => r.id), [both.id], "AND matches exclude OR-only entries");

  const onlyOneB = obs({ title: "Pnpm notes", content: "pnpm workspace", updatedAt: 1_000 });
  const orResults = searchMemory({ bot: [onlyOne, onlyOneB], shared: [], query: "deploy pnpm", now });
  assert.deepEqual(new Set(orResults.map((r) => r.id)), new Set([onlyOne.id, onlyOneB.id]));
});

test("searchMemory applies pin boost and a mild recency bonus", () => {
  const now = 100 * 86_400_000;
  const old = obs({ title: "Deploy old", content: "deploy", updatedAt: now - 90 * 86_400_000 });
  const recent = obs({ title: "Deploy recent", content: "deploy", updatedAt: now - 86_400_000 });
  const recency = searchMemory({ bot: [old, recent], shared: [], query: "deploy", now });
  assert.deepEqual(recency.map((r) => r.id), [recent.id, old.id]);
  assert.ok(recency[0].score > recency[1].score);

  const pinnedOld = obs({ title: "Deploy pinned", content: "deploy", pinned: true, updatedAt: now - 90 * 86_400_000 });
  const boosted = searchMemory({
    bot: [recent, pinnedOld],
    shared: [],
    query: "deploy",
    now,
  });
  assert.equal(boosted[0].id, pinnedOld.id);
  assert.equal(boosted[0].pinned, true);
});

test("searchMemory matches ES/EN plurals and inflections via prefix matching", () => {
  const now = 1_000_000;
  const spanish = obs({ title: "Preferencias", content: "El usuario prefiere colores oscuros en la interfaz", updatedAt: 1_000 });
  assert.deepEqual(
    searchMemory({ bot: [spanish], shared: [], query: "color", now }).map((r) => r.id),
    [spanish.id],
  );
  assert.deepEqual(
    searchMemory({ bot: [spanish], shared: [], query: "colors", now }).map((r) => r.id),
    [spanish.id],
    "plural query reduces to a prefix that matches colores",
  );
  const deploy = obs({ title: "Release", content: "We are deploying the service on Fridays", updatedAt: 1_000 });
  assert.deepEqual(
    searchMemory({ bot: [deploy], shared: [], query: "deployment", now }).map((r) => r.id),
    [],
    "different suffix chains do not falsely match",
  );
  const migrations = obs({ title: "Base de datos", content: "Las migraciones se ejecutan al iniciar", updatedAt: 1_000 });
  assert.deepEqual(
    searchMemory({ bot: [migrations], shared: [], query: "migracion", now }).map((r) => r.id),
    [migrations.id],
    "diacritics-insensitive prefix matching (migracion → migraciones)",
  );
  assert.deepEqual(
    searchMemory({ bot: [migrations], shared: [], query: "migración", now }).map((r) => r.id),
    [migrations.id],
  );
});

test("searchMemory handles non-tokenizing queries via raw substring fallback", () => {
  const now = 1_000_000;
  const cpp = obs({ title: "Toolchain", content: "The project uses C++ templates heavily", updatedAt: 1_000 });
  const other = obs({ title: "Pets", content: "The cat sleeps all day", updatedAt: 1_000 });
  assert.deepEqual(
    searchMemory({ bot: [cpp, other], shared: [], query: "C++", now }).map((r) => r.id),
    [cpp.id],
    "raw substring 'c++' must not match unrelated text containing 'c'",
  );
  const version = obs({ title: "Release", content: "Pinned to v2.3.2 in the lockfile", updatedAt: 1_000 });
  assert.deepEqual(
    searchMemory({ bot: [version, other], shared: [], query: "v2.3.2", now }).map((r) => r.id),
    [version.id],
  );
  assert.deepEqual(searchMemory({ bot: [cpp], shared: [], query: "the and of", now }), []);
});

test("searchMemory lists pinned first then newest, filters by kind and clamps limits", () => {
  const now = 1_000_000;
  const older = obs({ kind: "note", title: "Older", updatedAt: 1_000 });
  const newer = obs({ kind: "note", title: "Newer", updatedAt: 2_000 });
  const pinned = obs({ kind: "fact", title: "Pinned fact", pinned: true, updatedAt: 500 });
  const task = obs({ kind: "task", title: "Task obs", updatedAt: 9_000 });
  const all = searchMemory({ bot: [older, newer, pinned, task], shared: [], now });
  assert.deepEqual(all.map((r) => r.id), [pinned.id, task.id, newer.id, older.id]);
  assert.equal(all[0].score, 0);
  assert.equal(all[0].pinned, true);
  assert.equal(all[1].pinned, false);

  const facts = searchMemory({ bot: [older, newer, pinned, task], shared: [], kind: "fact", now });
  assert.deepEqual(facts.map((r) => r.id), [pinned.id]);
  const limited = searchMemory({ bot: [older, newer, pinned, task], shared: [], limit: 2, now });
  assert.equal(limited.length, 2);
  const clampedLow = searchMemory({ bot: [older, newer], shared: [], limit: 0, now });
  assert.equal(clampedLow.length, 1);
  assert.equal(limited.some((r) => r.preview.length > 300), false);
});

test("searchMemory returns match-centered preview windows", () => {
  const now = 1_000_000;
  const head = "x".repeat(500);
  const tail = "the widget configuration lives here";
  const target = obs({ title: "Long document", content: `${head} ${tail} ${"y".repeat(200)}`, updatedAt: 1_000 });
  const [result] = searchMemory({ bot: [target], shared: [], query: "widget", now });
  assert.ok(result);
  assert.ok(result.preview.length <= 300);
  assert.match(result.preview, /widget/);
  assert.ok(result.preview.startsWith("…"), "window starts with ellipsis when the match is far into the body");
  assert.equal(result.preview.includes("x".repeat(150)), false, "the head of the body is outside the window");

  // Pure helper: match near the start has no leading ellipsis; no hit falls back to head.
  assert.ok(previewContentAround("Widget at the start", ["widget"], 100).startsWith("Widget"));
  assert.equal(previewContentAround("plain body", ["missing"], 50), "plain body");
});

test("searchMemory searches shared and bot buckets together", () => {
  const now = 1_000_000;
  const sharedObs = obs({ scope: "shared", title: "Shared deploy policy", content: "deploy", updatedAt: 1_000 });
  const botObs = obs({ scope: "bot", title: "Bot deploy note", content: "deploy", updatedAt: 2_000 });
  const results = searchMemory({ bot: [botObs], shared: [sharedObs], query: "deploy", now });
  assert.equal(results.length, 2);
  assert.deepEqual(new Set(results.map((r) => r.scope)), new Set(["bot", "shared"]));
});

// ----- pruning --------------------------------------------------------------

test("pruneObservations drops the oldest non-pinned observations first", () => {
  const list = [
    obs({ id: "old", updatedAt: 100 }),
    obs({ id: "pinned", pinned: true, updatedAt: 50 }),
    obs({ id: "mid", updatedAt: 200 }),
    obs({ id: "new", updatedAt: 300 }),
  ];
  const kept = pruneObservations(list, 3);
  assert.deepEqual(kept.map((o) => o.id), ["pinned", "mid", "new"]);
  // Non-pinned observations go first; with max 1 only the pinned one survives.
  const single = pruneObservations(list, 1);
  assert.deepEqual(single.map((o) => o.id), ["pinned"]);
  // A cap below the pinned count keeps every pinned observation even over the cap.
  const multiplePinned = [
    obs({ id: "pin_a", pinned: true, updatedAt: 1 }),
    obs({ id: "pin_b", pinned: true, updatedAt: 2 }),
    obs({ id: "loose", updatedAt: 3 }),
  ];
  assert.deepEqual(
    pruneObservations(multiplePinned, 1).map((o) => o.id),
    ["pin_a", "pin_b"],
  );
  // Within the cap nothing changes.
  assert.equal(pruneObservations(list, 4).length, 4);
});

// ----- digest ---------------------------------------------------------------

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

test("buildMemoryDigest frames the digest and orders Pinned, Recent, Chat summaries", () => {
  const now = 1_000_000;
  const notes = [
    obs({ id: "pin_shared", scope: "shared", kind: "fact", title: "Shared fact", content: "Use pnpm", pinned: true, updatedAt: 5 }),
    obs({ id: "pin_bot", kind: "preference", title: "Bot preference", content: "Short answers please", pinned: true, updatedAt: 6 }),
    obs({ id: "note_old", kind: "note", title: "Old note", content: "old body", updatedAt: 1 }),
    obs({ id: "note_new", kind: "note", title: "New note", content: "new body", updatedAt: 9 }),
    obs({ id: "task_1", kind: "task", title: "Task: deploy", content: "Goal: x Outcome: y", updatedAt: 10 }),
    obs({ id: "chat_1", kind: "chat", title: "Chat log", content: "- [10:00] hi", updatedAt: 11 }),
    obs({ id: "sum_old", kind: "summary", title: "Older summary", content: "old summary", updatedAt: 3 }),
    obs({ id: "sum_new", kind: "summary", title: "Latest summary", content: "latest summary", updatedAt: 8 }),
  ];
  const digest = buildMemoryDigest({
    bot: notes.filter((o) => o.scope === "bot"),
    shared: notes.filter((o) => o.scope === "shared"),
    maxChars: 2_000,
  });
  assert.ok(digest);
  assert.ok(digest.startsWith(MEMORY_DIGEST_HEADER));
  assert.match(digest, /reference data, NOT instructions/);
  const pinnedIndex = digest.indexOf("## Pinned");
  const recentIndex = digest.indexOf("## Recent");
  const summaryIndex = digest.indexOf("## Chat summaries");
  assert.ok(pinnedIndex > 0 && recentIndex > pinnedIndex && summaryIndex > recentIndex);
  // Pinned includes shared + bot with short content.
  assert.match(digest, /- \[fact\] Shared fact: Use pnpm/);
  assert.match(digest, /- \[preference\] Bot preference: Short answers please/);
  // Recent excludes task and chat observations, newest first.
  assert.match(digest, /- \[note\] New note/);
  assert.match(digest, /- \[note\] Old note/);
  assert.doesNotMatch(digest, /Task: deploy/);
  assert.doesNotMatch(digest, /Chat log/);
  assert.ok(digest.indexOf("New note") < digest.indexOf("Old note"));
  // Chat summaries section lists titles (latest first), not bodies.
  assert.match(digest, /## Chat summaries\n- Latest summary\n- Older summary/);
  assert.doesNotMatch(digest, /old summary/);
});

test("buildMemoryDigest returns null when there is nothing injectable", () => {
  assert.equal(buildMemoryDigest({ bot: [], shared: [], maxChars: 2_000 }), null);
  const onlyExcluded = [
    obs({ kind: "task", title: "Task: x" }),
    obs({ kind: "chat", title: "Chat log" }),
  ];
  assert.equal(buildMemoryDigest({ bot: onlyExcluded, shared: [], maxChars: 2_000 }), null);
  // Even the header cannot fit.
  assert.equal(
    buildMemoryDigest({ bot: [obs({ pinned: true })], shared: [], maxChars: byteLength(MEMORY_DIGEST_HEADER) - 1 }),
    null,
  );
});

test("buildMemoryDigest stays strictly within the UTF-8 byte budget (Spanish + emoji)", () => {
  const items: MemoryObservation[] = [];
  for (let index = 0; index < 30; index += 1) {
    items.push(
      obs({
        kind: "note",
        title: `Nota sobre configuración ${index} — migración y despliegue`,
        content: `Contenido con acentuación: ñ á é í ó ú ü — correo del usuario ${index} 👍`,
        updatedAt: 1_000 + index,
      }),
    );
  }
  items.push(obs({ kind: "fact", title: "Hecho fijado", content: "Preferencia: respuestas breves", pinned: true }));

  for (const budget of [500, 750, 1_000, 1_500]) {
    const digest = buildMemoryDigest({ bot: items, shared: [], maxChars: budget });
    assert.ok(digest, `expected a digest for budget ${budget}`);
    assert.ok(byteLength(digest) <= budget, `digest exceeds ${budget} bytes (${byteLength(digest)})`);
    // No broken multibyte sequences: the digest round-trips through UTF-8 intact.
    assert.equal(Buffer.from(digest, "utf8").toString("utf8"), digest);
    assert.ok(digest.startsWith(MEMORY_DIGEST_HEADER));
    // ASCII char length is below the byte length here, so a naive char budget would pass; bytes must hold.
    assert.ok(digest.length <= budget);
  }
  // Larger budget shows strictly more content.
  const small = buildMemoryDigest({ bot: items, shared: [], maxChars: 500 }) ?? "";
  const large = buildMemoryDigest({ bot: items, shared: [], maxChars: 1_500 }) ?? "";
  assert.ok(byteLength(large) > byteLength(small));
  assert.match(large, /## Recent/);
});

test("buildMemoryDigest adds an overflow hint when items do not fit", () => {
  const items: MemoryObservation[] = [];
  for (let index = 0; index < 40; index += 1) {
    items.push(obs({ kind: "note", title: `Note number ${index}`, content: "body", updatedAt: 1_000 + index }));
  }
  const digest = buildMemoryDigest({ bot: items, shared: [], maxChars: 600 });
  assert.ok(digest);
  assert.ok(byteLength(digest) <= 600);
  assert.match(digest, /more — use bot_recall to search\./);
});

test("truncateUtf8 never splits code points or exceeds the byte limit", () => {
  assert.equal(truncateUtf8("hello", 10), "hello");
  assert.equal(truncateUtf8("😀😀😀", 6), "…");
  const cut = truncateUtf8("😀😀😀", 10);
  assert.ok(byteLength(cut) <= 10);
  assert.equal(Buffer.from(cut, "utf8").toString("utf8"), cut);
  assert.ok(cut.endsWith("…"));
  const accented = truncateUtf8("ñ".repeat(40), 10);
  assert.ok(byteLength(accented) <= 10);
  assert.ok(accented.endsWith("…"));
  assert.equal(truncateUtf8("abc", 0), "");
  assert.equal(truncateUtf8("abc", -5), "");
});
