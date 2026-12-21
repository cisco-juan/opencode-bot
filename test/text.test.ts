import { test } from "node:test";
import assert from "node:assert/strict";

import {
  extractAnchoredAssistantText,
  extractFinalAssistantText,
  formatBotList,
  formatMemoryNotes,
  formatStatus,
  formatTaskDetail,
  formatTaskList,
  summarizeTask,
  truncate,
} from "../src/bot/text.ts";
import type { BotInfo, BotStatus, BotTask } from "../src/bot/types.ts";

function makeTask(overrides: Partial<BotTask> = {}): BotTask {
  return {
    id: "t_1",
    botId: "default",
    title: "Check inbox",
    goal: "Read the inbox and summarize unread mail",
    status: "queued",
    createdAt: 1_000,
    updatedAt: 2_000,
    attempts: 0,
    ...overrides,
  };
}

function makeBot(overrides: Partial<BotInfo> = {}): BotInfo {
  return {
    id: "default",
    name: "Muse",
    model: "opencode/big-pickle",
    system: null,
    color: null,
    icon: null,
    sessionID: "ses_1",
    createdAt: 1,
    updatedAt: 2,
    active: true,
    busy: false,
    counts: { queued: 1, running: 0, scheduled: 1, done: 2, failed: 0, cancelled: 0 },
    context: null,
    memoryCount: 0,
    ...overrides,
  };
}

test("truncate keeps short text and enforces the max length", () => {
  assert.equal(truncate("hello", 10), "hello");
  assert.equal(truncate("hello", 5), "hello");
  assert.equal(truncate("hello world", 5), "hell…");
  assert.equal(truncate("hello world", 5).length, 5);
  assert.equal(truncate("hello", 0), "");
  assert.equal(truncate("hello", -3), "");
  assert.equal(truncate("hello", 1), "…");
  assert.ok(truncate("x".repeat(100), 20).length <= 20);
});

test("extractFinalAssistantText reads the text parts of the last assistant message", () => {
  const context = [
    { id: "u1", type: "user", text: "do the thing" },
    {
      id: "a1",
      type: "assistant",
      agent: "bot",
      model: { providerID: "opencode-go", id: "model-a" },
      content: [
        { type: "reasoning", text: "Let me think" },
        { type: "tool", id: "call_1", name: "read", state: { status: "completed" } },
        { type: "text", text: "First paragraph." },
        { type: "text", text: "Second paragraph." },
      ],
    },
    {
      id: "a2",
      type: "assistant",
      content: [
        { type: "tool", id: "call_2", name: "bot_task", state: { status: "completed" } },
        { type: "text", text: "Final answer." },
      ],
    },
  ];
  assert.equal(extractFinalAssistantText(context), "Final answer.");
});

test("extractFinalAssistantText joins multiple text parts of one message", () => {
  const context = [
    {
      type: "assistant",
      content: [
        { type: "text", text: "Part one." },
        { type: "reasoning", text: "hidden" },
        { type: "tool", name: "bash", state: {} },
        { type: "text", text: "Part two." },
      ],
    },
  ];
  assert.equal(extractFinalAssistantText(context), "Part one.\n\nPart two.");
});

test("extractFinalAssistantText skips trailing assistant messages without text", () => {
  const context = [
    { type: "assistant", content: [{ type: "text", text: "Earlier reply." }] },
    { type: "assistant", content: [{ type: "tool", id: "c1", name: "bash", state: {} }] },
    { type: "assistant", content: [{ type: "reasoning", text: "only thinking" }] },
  ];
  assert.equal(extractFinalAssistantText(context), "Earlier reply.");
});

test("extractFinalAssistantText tolerates envelopes and alternative shapes", () => {
  const assistant = { type: "assistant", content: [{ type: "text", text: "Envelope reply" }] };
  assert.equal(extractFinalAssistantText({ data: [assistant] }), "Envelope reply");
  assert.equal(extractFinalAssistantText({ messages: [assistant] }), "Envelope reply");
  assert.equal(
    extractFinalAssistantText([{ role: "assistant", content: [{ type: "text", text: "Role shape" }] }]),
    "Role shape",
  );
  assert.equal(
    extractFinalAssistantText([{ type: "assistant", content: "String content" }]),
    "String content",
  );
  assert.equal(extractFinalAssistantText([{ type: "assistant", text: "Flat text" }]), "Flat text");
  assert.equal(
    extractFinalAssistantText([{ type: "assistant", parts: [{ type: "text", text: "Parts shape" }] }]),
    "Parts shape",
  );
});

test("extractFinalAssistantText ignores non-assistant messages and garbage", () => {
  assert.equal(extractFinalAssistantText([]), "");
  assert.equal(extractFinalAssistantText(undefined), "");
  assert.equal(extractFinalAssistantText(null), "");
  assert.equal(extractFinalAssistantText("nope"), "");
  assert.equal(extractFinalAssistantText([{ type: "user", text: "hi" }]), "");
  assert.equal(extractFinalAssistantText([{ type: "assistant", content: [] }]), "");
  assert.equal(
    extractFinalAssistantText([
      null,
      42,
      { type: "synthetic", text: "Bot task update" },
      { type: "compaction", status: "completed", summary: "summary text" },
      { type: "idle", outcome: "succeeded" },
      { type: "assistant", content: [{ type: "reasoning", text: "x" }] },
    ]),
    "",
  );
  assert.equal(extractFinalAssistantText([{ type: "assistant", content: [{ type: "text", text: "   " }] }]), "");
});

test("extractFinalAssistantText picks the latest assistant reply in a persistent chat", () => {
  const context = [
    { type: "compaction", status: "completed", summary: "Earlier work summarized." },
    { type: "user", text: "First task", metadata: { "opencode-bot": { taskId: "t1" } } },
    { type: "assistant", content: [{ type: "text", text: "BOT_OK" }] },
    { type: "user", text: "Second task", metadata: { "opencode-bot": { taskId: "t2" } } },
    { type: "synthetic", text: "Bot task update" },
    { type: "assistant", content: [{ type: "text", text: "Second reply" }] },
  ];
  assert.equal(extractFinalAssistantText(context), "Second reply");
});

test("summarizeTask and formatTaskList render tasks", () => {
  const task = makeTask();
  assert.equal(summarizeTask(task), "t_1 [queued] Check inbox");
  assert.match(
    summarizeTask(makeTask({ routine: { everyMs: 3_600_000, nextRunAt: 5 } })),
    /every 1h/,
  );
  assert.equal(formatTaskList([]), "No bot tasks.");
  const list = formatTaskList([makeTask(), makeTask({ id: "t_2", title: "Second", status: "done" })]);
  assert.match(list, /Bot tasks \(2\):/);
  assert.match(list, /t_1 \[queued\] Check inbox/);
  assert.match(list, /t_2 \[done\] Second/);
});

test("formatStatus shows name, state, model, bots and counts", () => {
  const status: BotStatus = {
    name: "Muse",
    paused: false,
    model: "opencode-go/model-a",
    agent: "bot",
    activeBotId: "default",
    botCount: 2,
    counts: { queued: 1, running: 1, scheduled: 2, done: 3, failed: 4, cancelled: 5 },
  };
  const text = formatStatus(status);
  assert.match(text, /Muse — active/);
  assert.match(text, /Agent: bot/);
  assert.match(text, /Model: opencode-go\/model-a/);
  assert.match(text, /Bots: 2 \(active: default\)/);
  assert.match(text, /queued 1, running 1, scheduled 2, done 3, failed 4, cancelled 5/);

  const paused = formatStatus({ ...status, paused: true, model: null, activeBotId: null, botCount: 0 });
  assert.match(paused, /Muse — paused/);
  assert.match(paused, /Model: default/);
  assert.match(paused, /Bots: 0 \(active: none\)/);
});

test("formatTaskDetail includes bot, optional fields when present", () => {
  const detail = formatTaskDetail(
    makeTask({
      botId: "b_work",
      status: "done",
      startedAt: 1_500,
      finishedAt: 3_000,
      sessionID: "ses_1",
      originSessionID: "ses_0",
      model: "opencode-go/model-a",
      lastModel: "opencode-go/model-b#fast",
      attempts: 2,
      result: "Everything worked",
      routine: { everyMs: 60_000, nextRunAt: 63_000 },
    }),
  );
  assert.match(detail, /Task t_1/);
  assert.match(detail, /Bot: b_work/);
  assert.match(detail, /Title: Check inbox/);
  assert.match(detail, /Status: done/);
  assert.match(detail, /Goal: Read the inbox/);
  assert.match(detail, /Session: ses_1/);
  assert.match(detail, /Origin session: ses_0/);
  assert.match(detail, /Model: opencode-go\/model-a/);
  assert.match(detail, /Last model: opencode-go\/model-b#fast/);
  assert.match(detail, /Attempts: 2/);
  assert.match(detail, /Routine: every 1m/);
  assert.match(detail, /Result:\nEverything worked/);
  assert.doesNotMatch(detail, /Error:/);

  const failed = formatTaskDetail(makeTask({ status: "failed", error: "boom" }));
  assert.match(failed, /Error:\nboom/);
  assert.doesNotMatch(failed, /Started:/);
  assert.doesNotMatch(failed, /Finished:/);
  assert.doesNotMatch(failed, /Result:/);
  assert.doesNotMatch(failed, /Last model:/);
  assert.doesNotMatch(failed, /From bot:/);
  assert.doesNotMatch(failed, /Parent task:/);

  const delegated = formatTaskDetail(
    makeTask({ status: "running", fromBotId: "default", parentTaskId: "t_parent" }),
  );
  assert.match(delegated, /From bot: default/);
  assert.match(delegated, /Parent task: t_parent/);
});

test("formatMemoryNotes renders newest-first notes", () => {
  assert.equal(formatMemoryNotes([]), "No memories stored.");
  const text = formatMemoryNotes([
    { at: 2_000, text: "Second note" },
    { at: 1_000, text: "First\nnote" },
  ]);
  assert.match(text, /Memory \(2\):/);
  assert.match(text, /Second note/);
  assert.match(text, /First note/);
});

test("formatBotList renders id, name, tags, model, chat and counts", () => {
  assert.equal(formatBotList([]), "No bots.");
  const text = formatBotList([
    makeBot(),
    makeBot({
      id: "b_work",
      name: "Work",
      model: null,
      sessionID: null,
      active: false,
      busy: true,
      counts: { queued: 0, running: 1, scheduled: 0, done: 0, failed: 0, cancelled: 0 },
    }),
  ]);
  assert.match(text, /Bots \(2\):/);
  assert.match(text, /\* default {2}Muse \[active\] {2}model: opencode\/big-pickle {2}chat: ses_1/);
  assert.match(text, /\* b_work {2}Work \[busy\] {2}model: default {2}chat: none/);
  assert.match(text, /tasks: queued 1, running 0, scheduled 1, done 2, failed 0, cancelled 0/);
  assert.match(text, /tasks: queued 0, running 1, scheduled 0, done 0, failed 0, cancelled 0/);
});

// ----- anchored task result extraction -------------------------------------

function userPrompt(id: string, taskId: string, text = "task goal", botId = "default"): Record<string, unknown> {
  return {
    id,
    type: "user",
    text,
    metadata: { "opencode-bot": { taskId, botId } },
    time: { created: 1 },
  };
}

function assistantReply(text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: `msg_a_${text.slice(0, 6)}`,
    type: "assistant",
    content: [{ type: "reasoning", text: "thinking" }, { type: "text", text }],
    ...extra,
  };
}

function chatPrompt(text: string): Record<string, unknown> {
  return { id: "msg_user_chat", type: "user", text, time: { created: 2 } };
}

test("extractAnchoredAssistantText returns the task reply even when a user chat follows", () => {
  const context = [
    { id: "msg_old_u", type: "user", text: "earlier chat" },
    { id: "msg_old_a", type: "assistant", content: [{ type: "text", text: "earlier reply" }] },
    { type: "idle", outcome: "succeeded" },
    userPrompt("msg_opencode-bot-t_1-1", "t_1"),
    assistantReply("TASK_REPLY"),
    { type: "idle", outcome: "succeeded" },
    chatPrompt("what's the weather?"),
    assistantReply("USER_CHAT_REPLY"),
  ];
  assert.equal(
    extractAnchoredAssistantText(context, {
      promptID: "msg_opencode-bot-t_1-1",
      taskId: "t_1",
      botId: "default",
    }),
    "TASK_REPLY",
  );

  // Same context when only the metadata tag is usable (prompt id changed server-side).
  const withoutId = context.map((message) =>
    message === context[3] ? { ...message, id: "msg_server_generated" } : message,
  );
  assert.equal(
    extractAnchoredAssistantText({ data: withoutId }, { promptID: "msg_opencode-bot-t_1-1", taskId: "t_1", botId: "default" }),
    "TASK_REPLY",
  );
  assert.equal(extractAnchoredAssistantText(withoutId, { taskId: "t_1" }), "TASK_REPLY");
  // Mismatched botId for the same taskId does not match the metadata anchor.
  assert.equal(
    extractAnchoredAssistantText(withoutId, { promptID: "missing", taskId: "t_1", botId: "b_other" }),
    "USER_CHAT_REPLY",
  );
});

test("extractAnchoredAssistantText keeps the last text of a multi-step assistant turn", () => {
  const context = [
    userPrompt("msg_opencode-bot-t_2-1", "t_2"),
    assistantReply("Let me check the files first."),
    { id: "msg_a_tool", type: "assistant", content: [{ type: "tool", id: "call_1", name: "read", state: {} }] },
    assistantReply("Final answer: BOT_OK"),
    chatPrompt("thanks, also do X"),
    assistantReply("USER_CHAT_REPLY"),
  ];
  assert.equal(extractAnchoredAssistantText(context, { promptID: "msg_opencode-bot-t_2-1", taskId: "t_2" }), "Final answer: BOT_OK");
});

test("extractAnchoredAssistantText returns empty when the task turn has no text", () => {
  const context = [
    userPrompt("msg_opencode-bot-t_3-1", "t_3"),
    { type: "idle", outcome: "succeeded" },
    chatPrompt("user chatted before the task replied"),
    assistantReply("USER_CHAT_REPLY"),
  ];
  assert.equal(extractAnchoredAssistantText(context, { promptID: "msg_opencode-bot-t_3-1", taskId: "t_3" }), "");
});

test("extractAnchoredAssistantText anchors retries to the current attempt prompt id", () => {
  const context = [
    userPrompt("msg_opencode-bot-t_4-1", "t_4"),
    assistantReply("OLD_ATTEMPT_REPLY"),
    chatPrompt("user chat between attempts"),
    assistantReply("between-attempts chat reply"),
    userPrompt("msg_opencode-bot-t_4-2", "t_4"),
    assistantReply("CURRENT_ATTEMPT_REPLY"),
    chatPrompt("user chat after current attempt"),
    assistantReply("USER_CHAT_REPLY"),
  ];
  assert.equal(
    extractAnchoredAssistantText(context, { promptID: "msg_opencode-bot-t_4-2", taskId: "t_4" }),
    "CURRENT_ATTEMPT_REPLY",
  );
  assert.equal(
    extractAnchoredAssistantText(context, { promptID: "msg_opencode-bot-t_4-1", taskId: "t_4" }),
    "OLD_ATTEMPT_REPLY",
  );
  // Without the exact id, the latest metadata match (current attempt) wins.
  assert.equal(extractAnchoredAssistantText(context, { promptID: "gone", taskId: "t_4" }), "CURRENT_ATTEMPT_REPLY");
});

test("extractAnchoredAssistantText falls back to the latest assistant text when the prompt is missing", () => {
  // Compaction removed the task prompt: only a summary and later chat remain.
  const compacted = [
    { id: "msg_compaction", type: "compaction", status: "completed", summary: "summary" },
    chatPrompt("latest user message"),
    assistantReply("Latest fallback reply"),
  ];
  assert.equal(
    extractAnchoredAssistantText(compacted, { promptID: "msg_opencode-bot-t_9-1", taskId: "t_9", botId: "default" }),
    "Latest fallback reply",
  );
  // Envelopes and garbage shapes fall back safely.
  assert.equal(extractAnchoredAssistantText({ messages: compacted }, { taskId: "t_9" }), "Latest fallback reply");
  assert.equal(extractAnchoredAssistantText([], { promptID: "x", taskId: "t_9" }), "");
  assert.equal(extractAnchoredAssistantText(undefined, { taskId: "t_9" }), "");
});
