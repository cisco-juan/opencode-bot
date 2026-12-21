import { test } from "node:test";
import assert from "node:assert/strict";

import { BotRpc } from "../src/rpc.ts";

type Schema = Record<string, unknown>;

const rpc = BotRpc as unknown as {
  id: string;
  methods: Record<string, { input: Schema; output: Schema; errors?: unknown }>;
  events: Record<string, unknown>;
};

test("RPC contract id, methods and events", () => {
  assert.equal(rpc.id, "bot");
  assert.deepEqual(Object.keys(rpc.methods).sort(), [
    "cancelTask",
    "completeVaultRequest",
    "createBot",
    "deleteBot",
    "deleteMemory",
    "ensureChat",
    "getBot",
    "getMemory",
    "getSettings",
    "getTask",
    "listBots",
    "listMemory",
    "listTasks",
    "pinMemory",
    "retryTask",
    "saveMemory",
    "shareMemory",
    "status",
    "submitTask",
    "updateBot",
    "updateSettings",
  ]);
  assert.deepEqual(Object.keys(rpc.events), ["vaultRequest"]);
});

test("every RPC method has object input and output schemas with additionalProperties false", () => {
  for (const [name, method] of Object.entries(rpc.methods)) {
    for (const side of ["input", "output"] as const) {
      const schema = method[side];
      assert.equal(schema.type, "object", `${name}.${side} must be an object schema`);
      assert.equal(schema.additionalProperties, false, `${name}.${side} must reject unknown properties`);
      assert.ok(schema.properties !== undefined, `${name}.${side} needs properties`);
    }
  }
});

test("no-input methods use empty object inputs; required fields are exact", () => {
  for (const name of ["status", "getSettings", "listBots"]) {
    assert.deepEqual(rpc.methods[name].input, {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    });
  }

  const required = (method: string, side: "input" | "output") =>
    rpc.methods[method][side].required as string[];

  assert.deepEqual(required("listTasks", "input"), []);
  assert.deepEqual(required("listTasks", "output"), ["tasks"]);
  assert.deepEqual(required("getTask", "input"), ["id"]);
  assert.deepEqual(required("getTask", "output"), ["task"]);
  assert.deepEqual(required("submitTask", "input"), ["goal"]);
  assert.deepEqual(required("submitTask", "output"), ["task"]);
  assert.deepEqual(required("cancelTask", "input"), ["id"]);
  assert.deepEqual(required("cancelTask", "output"), ["task"]);
  assert.deepEqual(required("retryTask", "input"), ["id"]);
  assert.deepEqual(required("retryTask", "output"), ["task"]);
  assert.deepEqual(required("getSettings", "output"), ["settings"]);
  assert.deepEqual(required("updateSettings", "input"), []);
  assert.deepEqual(required("updateSettings", "output"), ["settings"]);
  assert.deepEqual(required("status", "output"), [
    "name",
    "paused",
    "model",
    "agent",
    "activeBotId",
    "botCount",
    "counts",
  ]);
  assert.deepEqual(required("listBots", "output"), ["bots"]);
  assert.deepEqual(required("getBot", "input"), ["id"]);
  assert.deepEqual(required("getBot", "output"), ["bot"]);
  assert.deepEqual(required("createBot", "input"), ["name"]);
  assert.deepEqual(required("createBot", "output"), ["bot"]);
  assert.deepEqual(required("updateBot", "input"), ["id"]);
  assert.deepEqual(required("updateBot", "output"), ["bot"]);
  assert.deepEqual(required("deleteBot", "input"), ["id"]);
  assert.deepEqual(required("deleteBot", "output"), ["deleted"]);
  assert.deepEqual(required("ensureChat", "input"), ["id"]);
  assert.deepEqual(required("ensureChat", "output"), ["sessionID", "directory", "created"]);
  assert.deepEqual(required("listMemory", "input"), []);
  assert.deepEqual(required("listMemory", "output"), ["observations"]);
  assert.deepEqual(required("getMemory", "input"), ["id"]);
  assert.deepEqual(required("getMemory", "output"), ["observation"]);
  assert.deepEqual(required("saveMemory", "input"), ["content"]);
  assert.deepEqual(required("saveMemory", "output"), ["observation"]);
  assert.deepEqual(required("deleteMemory", "input"), ["id"]);
  assert.deepEqual(required("deleteMemory", "output"), ["deleted"]);
  assert.deepEqual(required("pinMemory", "input"), ["id", "pinned"]);
  assert.deepEqual(required("pinMemory", "output"), ["observation"]);
  assert.deepEqual(required("shareMemory", "input"), ["id"]);
  assert.deepEqual(required("shareMemory", "output"), ["observation"]);
  assert.deepEqual(required("completeVaultRequest", "input"), ["requestId", "approved"]);
  assert.deepEqual(required("completeVaultRequest", "output"), ["accepted"]);
});

test("input properties match the documented shapes", () => {
  const props = (method: string) => rpc.methods[method].input.properties as Record<string, Schema>;

  assert.deepEqual(Object.keys(props("listTasks")).sort(), ["bot", "limit", "status"]);
  assert.deepEqual(Object.keys(props("getTask")), ["id"]);
  assert.deepEqual(Object.keys(props("submitTask")).sort(), [
    "bot",
    "every",
    "goal",
    "model",
    "originSessionID",
    "title",
  ]);
  assert.deepEqual(Object.keys(props("cancelTask")), ["id"]);
  assert.deepEqual(Object.keys(props("retryTask")), ["id"]);
  assert.deepEqual(Object.keys(props("updateSettings")).sort(), ["activeBotId", "notify", "paused"]);
  assert.deepEqual(Object.keys(props("createBot")).sort(), ["color", "icon", "model", "name", "system"]);
  assert.deepEqual(Object.keys(props("updateBot")).sort(), ["color", "icon", "id", "model", "name", "system"]);
  assert.deepEqual(Object.keys(props("deleteBot")), ["id"]);
  assert.deepEqual(Object.keys(props("ensureChat")), ["id"]);
  assert.deepEqual(Object.keys(props("getBot")), ["id"]);

  assert.deepEqual(props("updateBot").model, { anyOf: [{ type: "string" }, { type: "null" }] });
  assert.deepEqual(props("updateBot").system, { anyOf: [{ type: "string" }, { type: "null" }] });
  assert.deepEqual(props("updateBot").color, { anyOf: [{ type: "string" }, { type: "null" }] });
  assert.deepEqual(props("updateBot").icon, { anyOf: [{ type: "string" }, { type: "null" }] });
  assert.deepEqual(props("createBot").icon, { type: "string" });
  assert.equal(props("updateBot").name.type, "string");
  assert.equal(props("submitTask").goal.type, "string");
  assert.equal(props("submitTask").bot.type, "string");
  assert.equal(props("listTasks").limit.type, "integer");
  assert.equal(props("updateSettings").activeBotId.type, "string");

  assert.deepEqual(Object.keys(props("listMemory")).sort(), ["bot", "kind", "limit", "query", "scope"]);
  assert.deepEqual(Object.keys(props("getMemory")), ["id"]);
  assert.deepEqual(Object.keys(props("saveMemory")).sort(), [
    "bot",
    "content",
    "kind",
    "pinned",
    "scope",
    "title",
    "topic",
  ]);
  assert.deepEqual(Object.keys(props("deleteMemory")), ["id"]);
  assert.deepEqual(Object.keys(props("pinMemory")).sort(), ["id", "pinned"]);
  assert.deepEqual(Object.keys(props("shareMemory")), ["id"]);
  assert.deepEqual(Object.keys(props("completeVaultRequest")).sort(), [
    "approved",
    "bodyText",
    "error",
    "requestId",
    "status",
  ]);
  assert.equal(props("completeVaultRequest").requestId.type, "string");
  assert.equal(props("completeVaultRequest").requestId.maxLength, 128);
  assert.equal(props("completeVaultRequest").approved.type, "boolean");
  assert.equal(props("completeVaultRequest").status.type, "integer");
  assert.equal(props("completeVaultRequest").status.minimum, 0);
  assert.equal(props("completeVaultRequest").bodyText.type, "string");
  assert.equal(props("completeVaultRequest").bodyText.maxLength, 20000);
  assert.equal(props("completeVaultRequest").error.type, "string");
  assert.equal(props("completeVaultRequest").error.maxLength, 2000);
  assert.deepEqual(rpc.methods.completeVaultRequest.output.properties, {
    accepted: { type: "boolean" },
  });
  assert.deepEqual(props("listMemory").scope.enum, ["bot", "shared", "all"]);
  assert.deepEqual(props("saveMemory").scope.enum, ["bot", "shared"]);
  assert.deepEqual(props("saveMemory").kind.enum, [
    "note",
    "summary",
    "task",
    "chat",
    "fact",
    "decision",
    "preference",
    "bugfix",
    "pattern",
    "discovery",
  ]);
  assert.equal(props("pinMemory").pinned.type, "boolean");
  assert.equal(props("listMemory").limit.type, "integer");
  assert.equal(props("listMemory").limit.maximum, 50);
});

test("task schema marks botId required, includes optional model/lastModel", () => {
  const output = rpc.methods.getTask.output.properties as Record<string, Schema>;
  const taskSchema = (output.task as { anyOf: Schema[] }).anyOf[0];
  assert.equal(taskSchema.type, "object");
  const properties = taskSchema.properties as Record<string, Schema>;
  assert.deepEqual(properties.status.enum, [
    "queued",
    "running",
    "scheduled",
    "done",
    "failed",
    "cancelled",
  ]);
  assert.deepEqual(taskSchema.required, [
    "id",
    "botId",
    "title",
    "goal",
    "status",
    "createdAt",
    "updatedAt",
    "attempts",
  ]);
  assert.equal(properties.botId.type, "string");
  assert.equal(properties.model.type, "string");
  assert.equal(properties.lastModel.type, "string");
  assert.equal(properties.routine.type, "object");
  // Delegation lineage fields are optional and accepted by the strict task schema.
  assert.equal(properties.fromBotId.type, "string");
  assert.equal(properties.parentTaskId.type, "string");
  assert.equal(taskSchema.additionalProperties, false);
  assert.equal(taskSchema.required.includes("fromBotId"), false);
  assert.equal(taskSchema.required.includes("parentTaskId"), false);
});

test("BotInfo, SettingsView and Status output schemas carry the v0.2 fields", () => {
  const listOut = rpc.methods.listBots.output.properties as Record<string, Schema>;
  const botSchema = (listOut.bots as { items: Schema }).items;
  assert.deepEqual(botSchema.required, [
    "id",
    "name",
    "model",
    "system",
    "color",
    "icon",
    "sessionID",
    "createdAt",
    "updatedAt",
    "active",
    "busy",
    "counts",
    "context",
    "memoryCount",
  ]);
  const botProps = botSchema.properties as Record<string, Schema>;
  assert.deepEqual(botProps.icon, { anyOf: [{ type: "string" }, { type: "null" }] });
  assert.equal(botProps.active.type, "boolean");
  assert.equal(botProps.busy.type, "boolean");
  assert.equal(botProps.counts.type, "object");
  assert.deepEqual(botProps.memoryCount, { type: "integer", minimum: 0 });
  assert.deepEqual(botProps.context.anyOf, [
    {
      type: "object",
      properties: {
        messages: { type: "integer", minimum: 0 },
        tokens: { type: "number", minimum: 0 },
        window: { type: "number", minimum: 0 },
        percent: { type: "number", minimum: 0 },
      },
      required: ["messages", "tokens", "window", "percent"],
      additionalProperties: false,
    },
    { type: "null" },
  ]);

  const settings = rpc.methods.getSettings.output.properties as Record<string, Schema>;
  const settingsSchema = settings.settings as Schema;
  assert.deepEqual(settingsSchema.required, ["name", "model", "notify", "paused", "activeBotId"]);

  const status = rpc.methods.status.output.properties as Record<string, Schema>;
  assert.deepEqual(status.agent.enum, ["bot"]);
  assert.equal(status.activeBotId.anyOf !== undefined, true);
  assert.equal(status.botCount.type, "integer");
});

test("memory observation and preview schemas match the v0.3 model", () => {
  const saveOut = rpc.methods.saveMemory.output.properties as Record<string, Schema>;
  const observation = saveOut.observation as Schema;
  assert.equal(observation.type, "object");
  assert.deepEqual(observation.required, [
    "id",
    "scope",
    "kind",
    "title",
    "content",
    "createdAt",
    "updatedAt",
    "revision",
    "duplicates",
    "hash",
  ]);
  assert.equal(observation.additionalProperties, false);
  const obsProps = observation.properties as Record<string, Schema>;
  assert.deepEqual(obsProps.scope.enum, ["bot", "shared"]);
  assert.ok((obsProps.kind.enum as string[]).includes("chat"));
  assert.ok((obsProps.kind.enum as string[]).includes("task"));
  assert.equal(obsProps.revision.type, "integer");
  assert.equal(obsProps.duplicates.type, "integer");
  assert.equal(obsProps.pinned.type, "boolean");
  assert.equal(obsProps.external.type, "object");
  // Source is extensible (no additionalProperties: false) for future mirror adapters.
  assert.equal(obsProps.source.additionalProperties, undefined);
  assert.deepEqual(obsProps.source.required, ["type"]);
  assert.equal(obsProps.source.type, "object");

  // Observation-or-null for getMemory/pinMemory/shareMemory.
  for (const method of ["getMemory", "pinMemory", "shareMemory"]) {
    const out = rpc.methods[method].output.properties as Record<string, Schema>;
    const union = out.observation as { anyOf: Schema[] };
    assert.equal(union.anyOf.length, 2);
    assert.equal(union.anyOf[0].type, "object");
    assert.deepEqual(union.anyOf[1], { type: "null" });
  }

  const listOut = rpc.methods.listMemory.output.properties as Record<string, Schema>;
  const preview = (listOut.observations as { items: Schema }).items;
  assert.deepEqual(preview.required, ["id", "scope", "kind", "title", "preview", "updatedAt"]);
  assert.equal(preview.additionalProperties, false);
  const previewProps = preview.properties as Record<string, Schema>;
  assert.deepEqual(previewProps.scope.enum, ["bot", "shared"]);
  assert.equal(previewProps.pinned.type, "boolean");
  assert.equal(previewProps.score.type, "number");
  assert.equal(previewProps.topicKey.type, "string");
});

test("vaultRequest event schema matches the shared Desktop contract", () => {
  const event = rpc.events.vaultRequest as { schema: Schema };
  const schema = event.schema;
  assert.equal(schema.type, "object");
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(schema.required, ["requestId", "sessionID", "method", "url", "purpose", "expiresAt"]);
  const properties = schema.properties as Record<string, Schema>;
  assert.deepEqual(Object.keys(properties).sort(), [
    "body",
    "botId",
    "credential",
    "directory",
    "expiresAt",
    "headers",
    "method",
    "purpose",
    "requestId",
    "sessionID",
    "url",
  ]);
  assert.equal(properties.requestId.type, "string");
  assert.equal(properties.directory.type, "string");
  assert.equal(properties.sessionID.type, "string");
  assert.equal(properties.botId.type, "string");
  assert.equal(properties.method.type, "string");
  assert.equal(properties.url.type, "string");
  assert.deepEqual(properties.headers, { type: "object", additionalProperties: { type: "string" } });
  assert.equal(properties.body.type, "string");
  assert.equal(properties.purpose.type, "string");
  assert.equal(properties.credential.type, "string");
  assert.equal(properties.expiresAt.type, "number");
});
