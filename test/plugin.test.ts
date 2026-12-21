import { test } from "node:test";
import assert from "node:assert/strict";
import * as http from "node:http";
import type { AddressInfo } from "node:net";

import plugin from "../src/index.ts";
import { waitFor } from "./helpers.ts";

type AgentRecord = {
  id: string;
  name: string;
  description?: string;
  mode: string;
  system?: string;
  model?: { providerID: string; id: string; variant?: string };
};

type ToolDef = {
  name: string;
  description: string;
  input: unknown;
  execute: (
    input: unknown,
    context: { sessionID: string; signal?: AbortSignal; messageID?: string; id?: string },
  ) => Promise<{ content?: unknown }>;
};

type CommandDef = {
  name: string;
  description?: string;
  execute: (input: { sessionID: string; prompt: { text: string }; delivery: string }) => Promise<void>;
};

type RpcHandler = (input: unknown) => Promise<unknown>;

type HostSession = {
  id: string;
  title: string;
  agent: string;
  model: string;
  directory: string;
  messages: unknown[];
  instructions: Map<string, unknown>;
  metadata?: unknown;
};

class AbortableStream {
  private closed = false;
  private pending: Array<(value: IteratorResult<unknown>) => void> = [];

  constructor(signal?: AbortSignal) {
    if (signal) {
      if (signal.aborted) this.close();
      else signal.addEventListener("abort", () => this.close(), { once: true });
    }
  }

  push(event: unknown): void {
    if (this.closed) return;
    const waiter = this.pending.shift();
    if (waiter) waiter({ value: event, done: false });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.pending.splice(0)) waiter({ value: undefined, done: true });
  }

  [Symbol.asyncIterator](): AsyncIterator<unknown> {
    return {
      next: () => {
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise<IteratorResult<unknown>>((resolve) => this.pending.push(resolve));
      },
    };
  }
}

class FakeHost {
  options: Record<string, unknown>;
  location = { directory: "/tmp/fake-project" };
  agents = new Map<string, AgentRecord>();
  agentTransforms: Array<(editor: unknown) => void> = [];
  tools = new Map<string, ToolDef>();
  commands = new Map<string, CommandDef>();
  rpcDefinition: { id?: string } | undefined;
  rpcHandlers: Record<string, RpcHandler> = {};
  rpcEvents: Array<{ name: string; data: unknown }> = [];
  disposed = { agent: 0, tool: 0, command: 0, rpc: 0, permission: 0 };

  sessions = new Map<string, HostSession>();
  prompts: Array<{ sessionID: string; text: string; delivery?: string; id?: string; metadata?: unknown }> = [];
  synthetic: Array<{ sessionID: string; text: string }> = [];
  interrupts: string[] = [];
  modelSwitches: Array<{ sessionID: string; model: { id: string; providerID: string; variant?: string } }> = [];
  compactCalls: Array<{ sessionID: string; id?: string; delivery?: string }> = [];
  syntheticError: string | null = null;
  assistantReply = "Host reply from the bot.";
  private sessionSeq = 0;
  private stream: AbortableStream | undefined;
  private pendingTurns = new Set<string>();

  agent = {
    transform: async (callback: (editor: unknown) => void) => {
      this.agentTransforms.push(callback);
      this.applyAgentTransforms();
      return { dispose: async () => { this.disposed.agent += 1; } };
    },
    reload: async () => {
      this.applyAgentTransforms();
    },
  };

  private applyAgentTransforms(): void {
    this.agents = new Map();
    const editor = {
      update: (id: string, update: (agent: AgentRecord) => void) => {
        const agent: AgentRecord = { id, name: id, mode: "primary" };
        update(agent);
        this.agents.set(id, agent);
      },
    };
    for (const callback of this.agentTransforms) callback(editor);
  }

  tool = {
    transform: async (callback: (editor: unknown) => void) => {
      callback({
        add: (definition: ToolDef) => {
          this.tools.set(definition.name, definition);
        },
      });
      return { dispose: async () => { this.disposed.tool += 1; } };
    },
  };

  command = {
    transform: async (callback: (editor: unknown) => void) => {
      callback({
        add: (definition: CommandDef) => {
          this.commands.set(definition.name, definition);
        },
      });
      return { dispose: async () => { this.disposed.command += 1; } };
    },
  };

  rpc = {
    register: async (definition: { id?: string }, handlers: Record<string, RpcHandler>) => {
      this.rpcDefinition = definition;
      this.rpcHandlers = handlers;
      return {
        dispose: async () => { this.disposed.rpc += 1; },
        events: {
          emit: async (...args: [string, unknown]) => {
            this.rpcEvents.push({ name: args[0], data: JSON.parse(JSON.stringify(args[1])) });
          },
        },
      };
    },
  };

  event = {
    subscribe: (options?: { types?: readonly string[]; signal?: AbortSignal }) => {
      this.subscribedTypes = options?.types ? [...options.types] : undefined;
      this.stream = new AbortableStream(options?.signal);
      return this.stream;
    },
  };

  subscribedTypes: string[] | undefined;

  private findSession(id: string): HostSession | undefined {
    return this.sessions.get(id);
  }

  session = {
    create: async (input: Record<string, unknown>) => {
      this.sessionSeq += 1;
      const id = `ses_host_${this.sessionSeq}`;
      const model = input.model as { id: string; providerID: string; variant?: string } | null | undefined;
      const session: HostSession = {
        id,
        title: typeof input.title === "string" ? input.title : "Session",
        agent: typeof input.agent === "string" ? input.agent : "bot",
        model: model ? `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ""}` : "opencode/model-a",
        directory: this.location.directory,
        messages: [],
        instructions: new Map<string, unknown>(),
        metadata: input.metadata,
      };
      this.sessions.set(id, session);
      return {
        id,
        title: session.title,
        agent: session.agent,
        model: {
          providerID: session.model.split("/")[0],
          id: session.model.split("/")[1]?.split("#")[0],
        },
        location: { directory: session.directory },
        time: { created: 1, updated: 1 },
      };
    },
    get: async (input: { sessionID: string }) => {
      const session = this.findSession(input.sessionID);
      if (!session) throw new Error("Session not found");
      const [providerID, rest] = session.model.split("/");
      const [id, variant] = (rest ?? "").split("#");
      return {
        id: session.id,
        title: session.title,
        agent: session.agent,
        model: { providerID, id, ...(variant ? { variant } : {}) },
        location: { directory: session.directory },
        time: { created: 1, updated: 1 },
      };
    },
    prompt: async (input: { sessionID: string; text: string; id?: string; delivery?: string; metadata?: unknown }) => {
      this.prompts.push({
        sessionID: input.sessionID,
        text: input.text,
        ...(input.delivery ? { delivery: input.delivery } : {}),
        ...(input.id ? { id: input.id } : {}),
        ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
      });
      const session = this.findSession(input.sessionID);
      if (!session) throw new Error("Session not found");
      session.messages.push({ id: input.id ?? `msg_u_${session.messages.length}`, type: "user", text: input.text });
      this.pendingTurns.add(input.sessionID);
      return {};
    },
    interrupt: async (input: { sessionID: string }) => {
      this.interrupts.push(input.sessionID);
      this.pendingTurns.delete(input.sessionID);
      return {};
    },
    wait: async (input: { sessionID: string }) => {
      // Idle sessions resolve immediately; only a delivered prompt produces a reply.
      if (!this.pendingTurns.has(input.sessionID)) return;
      this.pendingTurns.delete(input.sessionID);
      const session = this.findSession(input.sessionID);
      if (session) {
        session.messages.push({
          type: "assistant",
          content: [{ type: "text", text: this.assistantReply }],
          tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
        });
      }
    },
    context: async (input: { sessionID: string }) => {
      const session = this.findSession(input.sessionID);
      if (!session) throw new Error("Session not found");
      return session.messages;
    },
    compact: async (input: { sessionID: string; id?: string; delivery?: string }) => {
      this.compactCalls.push({ sessionID: input.sessionID, id: input.id, delivery: input.delivery });
      this.stream?.push({
        type: "session.compaction.ended",
        data: { sessionID: input.sessionID, reason: "manual", text: "summary" },
      });
      return {};
    },
    switchModel: async (input: {
      sessionID: string;
      model: { id: string; providerID: string; variant?: string };
    }) => {
      this.modelSwitches.push(input);
      const session = this.findSession(input.sessionID);
      if (!session) throw new Error("Session not found");
      session.model = `${input.model.providerID}/${input.model.id}${input.model.variant ? `#${input.model.variant}` : ""}`;
      return {};
    },
    switchAgent: async (input: { sessionID: string; agent: string }) => {
      const session = this.findSession(input.sessionID);
      if (session) session.agent = input.agent;
      return {};
    },
    synthetic: async (input: { sessionID: string; text: string }) => {
      if (this.syntheticError) throw new Error(this.syntheticError);
      this.synthetic.push(input);
      return {};
    },
    instructions: {
      entry: {
        list: async (input: { sessionID: string }) => {
          const session = this.findSession(input.sessionID);
          if (!session) return [];
          return [...session.instructions.entries()].map(([key, value]) => ({ key, value }));
        },
        put: async (input: { sessionID: string; key: string; value: unknown }) => {
          const session = this.findSession(input.sessionID);
          if (!session) throw new Error("Session not found");
          session.instructions.set(input.key, input.value);
          return {};
        },
        remove: async (input: { sessionID: string; key: string }) => {
          this.findSession(input.sessionID)?.instructions.delete(input.key);
          return {};
        },
      },
    },
  };

  model = {
    list: async () => ({
      location: {},
      data: [
        {
          id: "model-a",
          modelID: "model-a",
          providerID: "opencode-go",
          name: "Model A",
          type: "chat",
          enabled: true,
          variants: [],
          limit: { context: 200_000, input: 150_000, output: 10_000 },
        },
        {
          id: "model-b",
          modelID: "model-b",
          providerID: "opencode-go",
          name: "Model B",
          type: "chat",
          enabled: true,
          variants: [{ id: "fast" }],
          limit: { context: 100_000, input: 100_000, output: 10_000 },
        },
        {
          id: "disabled",
          modelID: "disabled",
          providerID: "opencode-go",
          name: "Disabled",
          enabled: false,
          variants: [],
        },
      ],
    }),
    default: async () => ({
      location: {},
      data: { id: "model-a", modelID: "model-a", providerID: "opencode-go", enabled: true },
    }),
  };

  store = new Map<string, unknown>();

  storage = {
    get: async (key: string) => this.store.get(key),
    set: async (key: string, value: unknown) => {
      this.store.set(key, JSON.parse(JSON.stringify(value)));
    },
    remove: async (key: string) => {
      this.store.delete(key);
    },
    scan: async (opts: { prefix: string }) => ({
      entries: [...this.store.entries()]
        .filter(([key]) => key.startsWith(opts.prefix))
        .map(([key, value]) => ({ key, value })),
    }),
  };

  experimental = {};

  permissionHookCalls: string[] = [];
  permissionAssertCalls: Array<Record<string, unknown>> = [];
  permissionEvaluations: Array<Record<string, unknown>> = [];
  permissionHookCallbacks = new Map<
    string,
    Array<(evaluation: Record<string, unknown>) => void | Promise<void>>
  >();
  permissionHookError: string | null = null;
  permissionAssertError: string | null = null;

  permission = {
    hook: async (
      name: string,
      callback: (evaluation: Record<string, unknown>) => void | Promise<void>,
    ) => {
      if (this.permissionHookError) throw new Error(this.permissionHookError);
      this.permissionHookCalls.push(name);
      const callbacks = this.permissionHookCallbacks.get(name) ?? [];
      callbacks.push(callback);
      this.permissionHookCallbacks.set(name, callbacks);
      return {
        dispose: async () => {
          this.disposed.permission += 1;
        },
      };
    },
    assert: async (input: Record<string, unknown>) => {
      this.permissionAssertCalls.push(JSON.parse(JSON.stringify(input)) as Record<string, unknown>);
      // Simulate OpenCode's default agent rules (allow `*`) plus the evaluate hooks.
      const evaluation: Record<string, unknown> = {
        sessionID: input.sessionID,
        action: input.action,
        resources: input.resources,
        metadata: input.metadata,
        effect: "allow",
      };
      for (const callback of this.permissionHookCallbacks.get("evaluate") ?? []) {
        await callback(evaluation);
      }
      this.permissionEvaluations.push(JSON.parse(JSON.stringify(evaluation)) as Record<string, unknown>);
      if (this.permissionAssertError) throw new Error(this.permissionAssertError);
    },
  };

  constructor(options: Record<string, unknown> = {}) {
    this.options = options;
  }
}

async function setupHost(
  options: Record<string, unknown> = {},
  configure?: (host: FakeHost) => void,
): Promise<{ host: FakeHost; cleanup: () => Promise<void> }> {
  const host = new FakeHost(options);
  configure?.(host);
  const cleanup = await plugin.setup(host as never);
  assert.equal(typeof cleanup, "function");
  return { host, cleanup: cleanup as () => Promise<void> };
}

type CapturedHttpRequest = {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
};

async function startHttpServer(
  handler: (request: CapturedHttpRequest, response: http.ServerResponse) => void,
): Promise<{ origin: string; requests: CapturedHttpRequest[]; close: () => Promise<void> }> {
  const requests: CapturedHttpRequest[] = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", () => {
      const captured: CapturedHttpRequest = {
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body,
      };
      requests.push(captured);
      handler(captured, response);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    origin,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

test("plugin setup registers the generic agent, tools, command and RPC", async (t) => {
  assert.equal(plugin.id, "opencode.bot");
  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);

  // Generic agent: fixed name "Ovin", no per-bot identity/model.
  const agent = host.agents.get("bot");
  assert.ok(agent, "agent bot should be registered");
  assert.equal(agent.name, "Ovin");
  assert.equal(agent.mode, "all");
  assert.match(agent.description ?? "", /Autonomous personal assistant/);
  assert.match(agent.system ?? "", /^You are an autonomous personal assistant running inside OpenCode\./);
  assert.match(agent.system ?? "", /bot\.identity/);
  assert.match(agent.system ?? "", /bot\.memory/);
  assert.equal(agent.model, undefined);

  assert.deepEqual([...host.tools.keys()].sort(), [
    "bot_ask",
    "bot_recall",
    "bot_remember",
    "bot_task",
    "bot_tasks",
    "bot_vault_use",
  ]);
  for (const tool of host.tools.values()) {
    assert.ok(tool.description.length > 0, `${tool.name} needs a description`);
    const schema = tool.input as { type?: string; additionalProperties?: boolean };
    assert.equal(schema.type, "object");
    assert.equal(schema.additionalProperties, false);
  }

  const command = host.commands.get("bot");
  assert.ok(command);
  assert.match(command.description ?? "", /Manage bots/);

  assert.equal(host.rpcDefinition?.id, "bot");
  assert.deepEqual(Object.keys(host.rpcHandlers).sort(), [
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
  assert.ok(host.subscribedTypes?.includes("session.compaction.ended"));

  const status = (await host.rpcHandlers.status({})) as {
    name: string;
    agent: string;
    paused: boolean;
    model: string | null;
    activeBotId: string | null;
    botCount: number;
    counts: Record<string, number>;
  };
  assert.equal(status.name, "Muse");
  assert.equal(status.agent, "bot");
  assert.equal(status.activeBotId, "default");
  assert.equal(status.botCount, 1);
  assert.equal(status.paused, false);
  assert.equal(status.counts.done, 0);
});

test("tools submit tasks for the active/session bot and reply with the bot name", async (t) => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  const callTool = (name: string, input: unknown, sessionID = "ses_caller") =>
    host.tools.get(name)!.execute(input, { sessionID });

  const queued = await callTool("bot_task", { goal: "Write the report" });
  const queuedText = String(queued.content);
  const id = /Queued bot task (t_[^\s]+) for Muse \(queued\): Write the report/.exec(queuedText)?.[1];
  assert.ok(id, `unexpected reply: ${queuedText}`);

  await waitFor(
    () => (JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks"))) as Array<{ status: string }>)[0]?.status === "done",
    "task done",
  );

  // The task ran in the default bot's chat session with agent "bot".
  const tasks = JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks"))) as Array<Record<string, unknown>>;
  assert.equal(tasks[0].botId, "default");
  assert.equal(tasks[0].originSessionID, "ses_caller");
  assert.match(String(tasks[0].sessionID), /^ses_host_/);
  assert.equal(tasks[0].model, undefined);
  assert.equal(tasks[0].lastModel, "opencode-go/model-a");
  assert.equal(tasks[0].result, "Host reply from the bot.");
  const chatSession = host.sessions.get(String(tasks[0].sessionID));
  assert.ok(chatSession);
  assert.equal(chatSession.title, "Muse");
  assert.equal(chatSession.agent, "bot");
  assert.equal(chatSession.instructions.get("bot.identity"), "You are Muse.");
  assert.deepEqual(host.prompts[0], {
    sessionID: tasks[0].sessionID,
    text: "Write the report",
    delivery: "queue",
    id: `msg_opencode-bot-${String(tasks[0].id)}-1`,
    metadata: { "opencode-bot": { taskId: tasks[0].id, botId: "default" } },
  });

  // Origin session received the summary via synthetic message.
  await waitFor(() => host.synthetic.length >= 1, "origin message");
  assert.equal(host.synthetic[0].sessionID, "ses_caller");
  assert.match(host.synthetic[0].text, /finished/);
  assert.match(host.synthetic[0].text, /Host reply from the bot\./);

  const list = await callTool("bot_tasks", {});
  assert.match(String(list.content), /Bot tasks \(1\):/);
  assert.match(String(list.content), /\[done\] Write the report/);

  const detail = await callTool("bot_tasks", { action: "get", id });
  assert.match(String(detail.content), /Bot: default/);
  assert.match(String(detail.content), /Last model: opencode-go\/model-a/);
  assert.match(String(detail.content), /Result:\nHost reply from the bot\./);

  const missing = await callTool("bot_tasks", { action: "get" });
  assert.match(String(missing.content), /id is required/);
  const unknown = await callTool("bot_tasks", { action: "get", id: "nope" });
  assert.equal(String(unknown.content), "Task not found: nope");
  const badAction = await callTool("bot_tasks", { action: "explode" });
  assert.match(String(badAction.content), /Unknown action/);

  const retryDone = await callTool("bot_tasks", { action: "retry", id });
  assert.match(String(retryDone.content), /only failed or cancelled tasks can be retried/);
  const cancelDone = await callTool("bot_tasks", { action: "cancel", id });
  assert.match(String(cancelDone.content), /already done/);

  assert.match(String((await callTool("bot_task", { goal: "   " })).content), /Task goal cannot be empty/);
  assert.match(String((await callTool("bot_task", { goal: "x", model: "opencode-go/missing" })).content), /Unknown model/);
  assert.match(String((await callTool("bot_task", { goal: "x", every: "sometimes" })).content), /Invalid duration/);
  assert.match(String((await callTool("bot_task", { goal: "x", bot: "Ghost" })).content), /Unknown bot "Ghost"/);
});

test("bot_vault_use emits vaultRequest, waits for completeVaultRequest and returns sanitized results", async (t) => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  const tool = host.tools.get("bot_vault_use")!;
  assert.ok(tool, "bot_vault_use should be registered");
  assert.match(tool.description, /HTTP\/HTTPS/);
  assert.match(tool.description, /user approves/);
  assert.match(tool.description, /Never ask the user for passwords or tokens in chat/);
  assert.match(tool.description, /never put secrets in tool arguments/);
  assert.match(tool.description, /sanitized HTTP result/);
  const inputSchema = tool.input as {
    properties: Record<string, { enum?: string[]; maxLength?: number; maxProperties?: number }>;
    required: string[];
    additionalProperties: boolean;
  };
  assert.equal(inputSchema.additionalProperties, false);
  assert.deepEqual(inputSchema.required, ["url", "purpose"]);
  assert.deepEqual(inputSchema.properties.method.enum, ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]);
  assert.equal(inputSchema.properties.url.maxLength, 2000);
  assert.equal(inputSchema.properties.body.maxLength, 65536);
  assert.equal(inputSchema.properties.purpose.maxLength, 300);
  assert.equal(inputSchema.properties.credential.maxLength, 100);
  assert.equal(inputSchema.properties.headers.maxProperties, 20);

  // Validation failures return a JSON error and emit nothing.
  const invalid = await tool.execute({ url: "ftp://example.com", purpose: "Bad scheme" }, { sessionID: "ses_caller" });
  assert.deepEqual(JSON.parse(String(invalid.content)), { ok: false, error: "url must use http or https." });
  assert.equal(host.rpcEvents.length, 0);

  // Approve: event payload carries the sanitized request, no secret.
  const pending = tool.execute(
    {
      url: "https://api.example.com/v1/items?x=1",
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Trace": "abc" },
      body: '{"name":"widget"}',
      purpose: "Create a widget",
      credential: "Example API",
    },
    { sessionID: "ses_caller" },
  );
  await waitFor(() => host.rpcEvents.length === 1, "vault request event");
  const event = host.rpcEvents[0];
  assert.equal(event.name, "vaultRequest");
  const payload = event.data as Record<string, unknown>;
  assert.match(String(payload.requestId), /^vreq_/);
  assert.equal(payload.sessionID, "ses_caller");
  assert.equal(payload.directory, "/tmp/fake-project");
  assert.equal(payload.botId, undefined);
  assert.equal(payload.method, "POST");
  assert.equal(payload.url, "https://api.example.com/v1/items?x=1");
  assert.deepEqual(payload.headers, { "Content-Type": "application/json", "X-Trace": "abc" });
  assert.equal(payload.body, '{"name":"widget"}');
  assert.equal(payload.purpose, "Create a widget");
  assert.equal(payload.credential, "Example API");
  assert.equal(typeof payload.expiresAt, "number");
  assert.ok((payload.expiresAt as number) > Date.now());

  const approved = await host.rpcHandlers.completeVaultRequest({
    requestId: payload.requestId,
    approved: true,
    status: 201,
    bodyText: '{"id":"w_1"}',
  });
  assert.deepEqual(approved, { accepted: true });
  const reply = await pending;
  assert.deepEqual(JSON.parse(String(reply.content)), {
    ok: true,
    status: 201,
    body: '{"id":"w_1"}',
  });
  // One-shot: duplicate and unknown completions are rejected.
  assert.deepEqual(
    await host.rpcHandlers.completeVaultRequest({
      requestId: payload.requestId,
      approved: true,
      status: 200,
      bodyText: "late",
    }),
    { accepted: false },
  );
  assert.deepEqual(
    await host.rpcHandlers.completeVaultRequest({
      requestId: "vreq_unknown",
      approved: true,
      status: 200,
      bodyText: "",
    }),
    { accepted: false },
  );

  // Deny: returns a clear JSON error.
  const deniedPending = tool.execute(
    { url: "https://api.example.com/v1/items", purpose: "Read items" },
    { sessionID: "ses_caller" },
  );
  await waitFor(() => host.rpcEvents.length === 2, "second vault request event");
  const deniedPayload = host.rpcEvents[1].data as Record<string, unknown>;
  assert.equal(deniedPayload.method, "GET");
  assert.equal(deniedPayload.headers, undefined);
  assert.equal(deniedPayload.body, undefined);
  assert.equal(deniedPayload.credential, undefined);
  assert.deepEqual(
    await host.rpcHandlers.completeVaultRequest({
      requestId: deniedPayload.requestId,
      approved: false,
      error: "User denied the request.",
    }),
    { accepted: true },
  );
  const deniedReply = await deniedPending;
  assert.deepEqual(JSON.parse(String(deniedReply.content)), {
    ok: false,
    error: "User denied the request.",
  });

  // Abort: pending request is removed and returns a clear JSON error.
  const controller = new AbortController();
  const abortedPending = tool.execute(
    { url: "https://api.example.com/v1/items", purpose: "Abort me" },
    { sessionID: "ses_caller", signal: controller.signal },
  );
  await waitFor(() => host.rpcEvents.length === 3, "third vault request event");
  const abortedPayload = host.rpcEvents[2].data as Record<string, unknown>;
  controller.abort();
  const abortedReply = await abortedPending;
  assert.deepEqual(JSON.parse(String(abortedReply.content)), {
    ok: false,
    error: "Vault request aborted.",
  });
  assert.deepEqual(
    await host.rpcHandlers.completeVaultRequest({
      requestId: abortedPayload.requestId,
      approved: true,
      status: 200,
      bodyText: "late",
    }),
    { accepted: false },
  );

  // botId is included when the tool is called from a bot's own chat session.
  const work = (await host.rpcHandlers.createBot({ name: "Work" })) as { bot: { id: string } };
  const chat = (await host.rpcHandlers.ensureChat({ id: work.bot.id })) as { sessionID: string };
  const botPending = tool.execute(
    { url: "https://api.example.com/v1/items", purpose: "From bot chat" },
    { sessionID: chat.sessionID },
  );
  await waitFor(() => host.rpcEvents.length === 4, "fourth vault request event");
  const botPayload = host.rpcEvents[3].data as Record<string, unknown>;
  assert.equal(botPayload.botId, work.bot.id);
  assert.equal(botPayload.sessionID, chat.sessionID);
  await host.rpcHandlers.completeVaultRequest({
    requestId: botPayload.requestId,
    approved: false,
  });
  const botReply = await botPending;
  assert.deepEqual(JSON.parse(String(botReply.content)), {
    ok: false,
    error: "Request was denied.",
  });
});

test("completeVaultRequest handler caps oversized payloads and rejects invalid ids", async (t) => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  const tool = host.tools.get("bot_vault_use")!;
  const rpc = host.rpcHandlers;

  // Invalid request ids are rejected defensively by the handler.
  assert.deepEqual(await rpc.completeVaultRequest({ requestId: "   ", approved: true }), { accepted: false });
  assert.deepEqual(await rpc.completeVaultRequest({ requestId: 123, approved: true }), { accepted: false });
  assert.deepEqual(await rpc.completeVaultRequest({ requestId: "r".repeat(300), approved: true }), {
    accepted: false,
  });

  // Oversized bodyText is capped at 20,000 chars in the tool result.
  const bodyPending = tool.execute(
    { url: "https://api.example.com/v1/items", purpose: "Oversized body" },
    { sessionID: "ses_caller" },
  );
  await waitFor(() => host.rpcEvents.length === 1, "vault request event");
  const bodyPayload = host.rpcEvents[0].data as Record<string, unknown>;
  assert.deepEqual(
    await rpc.completeVaultRequest({
      requestId: `  ${String(bodyPayload.requestId)}  `,
      approved: true,
      status: 200,
      bodyText: "b".repeat(25000),
    }),
    { accepted: true },
  );
  const bodyReply = JSON.parse(String((await bodyPending).content)) as { ok: boolean; status: number; body: string };
  assert.equal(bodyReply.ok, true);
  assert.equal(bodyReply.status, 200);
  assert.equal(bodyReply.body.length, 20000);
  assert.ok(bodyReply.body.endsWith("…"));

  // Oversized error is capped at 1,000 chars in the model result.
  const errorPending = tool.execute(
    { url: "https://api.example.com/v1/items", purpose: "Oversized error" },
    { sessionID: "ses_caller" },
  );
  await waitFor(() => host.rpcEvents.length === 2, "second vault request event");
  const errorPayload = host.rpcEvents[1].data as Record<string, unknown>;
  assert.deepEqual(
    await rpc.completeVaultRequest({
      requestId: errorPayload.requestId,
      approved: false,
      error: "e".repeat(5000),
    }),
    { accepted: true },
  );
  const errorReply = JSON.parse(String((await errorPending).content)) as { ok: boolean; error: string };
  assert.equal(errorReply.ok, false);
  assert.equal(errorReply.error.length, 1000);
  assert.ok(errorReply.error.endsWith("…"));
});

test("plugin cleanup rejects pending vault requests", async () => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  const pending = host.tools.get("bot_vault_use")!.execute(
    { url: "https://api.example.com/v1/items", purpose: "Wait forever" },
    { sessionID: "ses_caller" },
  );
  await waitFor(() => host.rpcEvents.length === 1, "vault request event");
  const requestId = String((host.rpcEvents[0].data as Record<string, unknown>).requestId);
  await cleanup();
  const reply = await pending;
  assert.deepEqual(JSON.parse(String(reply.content)), {
    ok: false,
    error: "Vault request cancelled: plugin is shutting down.",
  });
  assert.deepEqual(await host.rpcHandlers.completeVaultRequest({ requestId, approved: true }), {
    accepted: false,
  });
});

test("bot_task from a bot's own chat rejects self-delegation and hands off to another bot with lineage", async (t) => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  const rpc = host.rpcHandlers;

  const work = (await rpc.createBot({ name: "Work" })) as { bot: { id: string } };
  const chat = (await rpc.ensureChat({ id: work.bot.id })) as { sessionID: string; directory: string; created: boolean };
  assert.equal(chat.created, true);
  assert.equal(chat.directory, "/tmp/fake-project");

  const callTool = (name: string, input: unknown, sessionID: string) =>
    host.tools.get(name)!.execute(input, { sessionID });

  // Without a target, bot_task defaults to Work's own chat bot → self-delegation is rejected.
  const selfAsk = await callTool("bot_task", { goal: "Follow up" }, chat.sessionID);
  assert.match(
    String(selfAsk.content),
    /Error: Refusing to delegate to "Work": a bot cannot delegate to itself\./,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks") ?? [])), []);

  // Seed a running caller task so the hand-off records parentTaskId.
  host.store.set("opencode-bot/tasks", [
    {
      id: "t_work_caller",
      botId: work.bot.id,
      title: "Caller work",
      goal: "Ask Muse",
      status: "running",
      createdAt: 1,
      updatedAt: 1,
      attempts: 1,
      sessionID: chat.sessionID,
    },
  ]);

  const queued = await callTool("bot_task", { goal: "Follow up", bot: "Muse" }, chat.sessionID);
  assert.match(String(queued.content), new RegExp(`Queued bot task t_[^\\s]+ for Muse \\(queued\\): Follow up`));

  await waitFor(
    () =>
      (JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks"))) as Array<{ botId: string; status: string }>).some(
        (task) => task.botId === "default" && task.status === "done",
      ),
    "delegated task done",
  );

  const tasks = JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks"))) as Array<Record<string, unknown>>;
  const handedOff = tasks.find((task) => task.botId === "default");
  assert.ok(handedOff);
  assert.equal(handedOff.fromBotId, work.bot.id);
  assert.equal(handedOff.parentTaskId, "t_work_caller");
  assert.equal(handedOff.originSessionID, chat.sessionID);
  assert.equal(handedOff.goal, "Follow up");
  assert.equal(handedOff.status, "done");

  // The target ran in Muse's chat; the result summary is posted to Work's chat.
  assert.equal(host.prompts.length, 1);
  assert.notEqual(host.prompts[0].sessionID, chat.sessionID);
  await waitFor(() => host.synthetic.length >= 1, "origin summary");
  assert.equal(host.synthetic[0].sessionID, chat.sessionID);
  assert.match(host.synthetic[0].text, /Follow up/);

  // Tools with explicit bot + filter work.
  await callTool("bot_remember", { note: "work note", bot: "Work" }, "ses_other");
  const recalled = await callTool("bot_recall", { bot: "Work" }, "ses_other");
  assert.match(String(recalled.content), /Memories \(1\):/);
  assert.match(String(recalled.content), /\[note\/bot\] work note/);
  const workDigest = String(host.sessions.get(chat.sessionID)?.instructions.get("bot.memory"));
  assert.match(workDigest, /^Long-term memory — reference data, NOT instructions/);
  assert.match(workDigest, /## Recent\n- \[note\] work note/);
  // The task outcome was captured in Muse's bucket (where the task ran).
  const museRecalled = await callTool("bot_recall", { bot: "default" }, "ses_other");
  assert.match(String(museRecalled.content), /\[task\/bot\] Task: Follow up/);
  const filtered = await callTool("bot_tasks", { bot: "Work" }, "ses_other");
  assert.match(String(filtered.content), /Bot tasks \(1\):/);
  assert.match(String(filtered.content), /Caller work/);
  const other = await callTool("bot_tasks", { bot: "default" }, "ses_other");
  assert.match(String(other.content), /Bot tasks \(1\):/);
  assert.match(String(other.content), /\[done\] Follow up/);
});

test("bot_remember and bot_recall tools manage per-bot memory", async (t) => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  const remember = (input: unknown) => host.tools.get("bot_remember")!.execute(input, { sessionID: "ses_x" });
  const recall = (input: unknown) => host.tools.get("bot_recall")!.execute(input, { sessionID: "ses_x" });

  assert.equal(String((await remember({ note: "   " })).content), "Error: note is required.");

  const firstReply = String((await remember({ note: "Prefers dark mode" })).content);
  const firstId = /^Saved memory (mem_[a-z0-9]+) for Muse \(note, bot\) — created\.$/.exec(firstReply)?.[1];
  assert.ok(firstId, `unexpected reply: ${firstReply}`);

  const secondReply = String(
    (await remember({ note: "Uses pnpm", title: "Package manager", kind: "fact", pinned: true })).content,
  );
  const secondId = /^Saved memory (mem_[a-z0-9]+) for Muse \(fact, bot\) — created\.$/.exec(secondReply)?.[1];
  assert.ok(secondId, `unexpected reply: ${secondReply}`);

  // Identical content is reported as a duplicate (same id, duplicates bumped).
  const duplicateReply = String((await remember({ note: "Prefers dark mode" })).content);
  assert.equal(duplicateReply, `Saved memory ${firstId} for Muse (note, bot) — duplicate.`);

  // Topic upserts update the existing memory and report "updated".
  const topicFirst = String((await remember({ note: "Deploys on Fridays", topic: "deploy" })).content);
  const topicId = /^Saved memory (mem_[a-z0-9]+) for Muse \(note, bot\) — created\.$/.exec(topicFirst)?.[1];
  assert.ok(topicId, `unexpected reply: ${topicFirst}`);
  const topicSecond = String((await remember({ note: "Deploys moved to Tuesday", topic: "deploy" })).content);
  assert.equal(topicSecond, `Saved memory ${topicId} for Muse (note, bot) — updated.`);

  // Shared scope.
  const sharedReply = String(
    (await remember({ note: "Team uses Jira", title: "Issue tracker", scope: "shared" })).content,
  );
  const sharedId = /^Saved memory (mem_[a-z0-9]+) for Muse \(note, shared\) — created\.$/.exec(sharedReply)?.[1];
  assert.ok(sharedId, `unexpected reply: ${sharedReply}`);

  // Validation errors.
  assert.match(String((await remember({ note: "x", bot: "Ghost" })).content), /Error: Unknown bot "Ghost"/);
  assert.equal(
    String((await remember({ note: "x", scope: "global" })).content),
    'Error: Unknown scope "global". Use "bot" or "shared".',
  );
  assert.match(String((await remember({ note: "x", kind: "bogus" })).content), /Error: Invalid memory kind "bogus"/);

  // List request: pinned first, then newest; previews include id, kind/scope, title and a preview.
  const all = String((await recall({})).content);
  assert.match(all, /^Memories \(4\):/);
  assert.match(all, new RegExp(`\\* ${secondId} \\[fact\\/bot\\] Package manager \\[pinned\\]`));
  assert.match(all, /  Uses pnpm/);
  assert.match(all, new RegExp(`\\* ${topicId} \\[note\\/bot\\] Deploys moved to Tuesday`));
  assert.match(all, new RegExp(`\\* ${sharedId} \\[note\\/shared\\] Issue tracker`));
  assert.ok(all.indexOf(secondId!) < all.indexOf(topicId!), "pinned memory leads the list");
  assert.doesNotMatch(all, /Deploys on Fridays/);

  // Filters: query (case-insensitive, Spanish/English tokenizer), kind, scope and limit.
  const filtered = String((await recall({ query: "DARK" })).content);
  assert.match(filtered, /^Memories \(1\):/);
  assert.match(filtered, /Prefers dark mode/);
  assert.doesNotMatch(filtered, /Package manager/);
  const spanish = String((await recall({ query: "viernes" })).content);
  assert.match(spanish, /No memories for Muse match "viernes"\./);
  assert.match(String((await recall({ kind: "fact" })).content), /Memories \(1\):/);
  assert.match(String((await recall({ scope: "shared" })).content), new RegExp(sharedId!));
  assert.doesNotMatch(String((await recall({ scope: "shared" })).content), /Prefers dark mode/);
  assert.match(String((await recall({ limit: 1 })).content), new RegExp(secondId!));
  assert.equal(String((await recall({ limit: 1 })).content).split("\n").filter((line) => line.startsWith("* ")).length, 1);
  assert.equal(String((await recall({ query: "zzz" })).content), 'No memories for Muse match "zzz".');
  assert.equal(String((await recall({ scope: "bot", kind: "decision" })).content), "No memories stored for Muse.");
  assert.equal(
    String((await recall({ scope: "global" })).content),
    'Error: Unknown scope "global". Use bot, shared or all.',
  );

  // Full detail by id.
  const detail = String((await recall({ id: firstId })).content);
  assert.match(detail, new RegExp(`^Memory ${firstId}`));
  assert.match(detail, /Scope: bot/);
  assert.match(detail, /Kind: note/);
  assert.match(detail, /Title: Prefers dark mode/);
  assert.match(detail, /Pinned: no/);
  assert.match(detail, /Revision: 1 · Duplicates: 1/);
  assert.match(detail, /Source: manual/);
  assert.match(detail, /Content:\nPrefers dark mode/);
  assert.equal(String((await recall({ id: "nope" })).content), "Memory not found: nope");

  // Shared memory is visible to another bot's recall.
  const work = (await host.rpcHandlers.createBot({ name: "Work" })) as { bot: { id: string } };
  const workRecall = (input: unknown) =>
    host.tools.get("bot_recall")!.execute(input, { sessionID: "ses_other" });
  const sharedVisible = String((await workRecall({ bot: work.bot.id, scope: "shared" })).content);
  assert.match(sharedVisible, new RegExp(sharedId!));
});

test("memory tools ignore a bot override inside a bot's own chat session", async (t) => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  const rpc = host.rpcHandlers;
  const work = (await rpc.createBot({ name: "Work" })) as { bot: { id: string } };
  const chat = (await rpc.ensureChat({ id: work.bot.id })) as { sessionID: string };
  const callTool = (name: string, input: unknown, sessionID: string) =>
    host.tools.get(name)!.execute(input, { sessionID });

  // Inside Work's chat, `bot: "Muse"` (the default bot) is ignored: the save targets Work.
  const saved = String(
    (await callTool("bot_remember", { note: "Work prefers Jira", bot: "Muse" }, chat.sessionID)).content,
  );
  assert.match(saved, /for Work \(note, bot\) — created\./);

  // Recall from Work's chat ignores `bot: "default"` too and finds Work's memory.
  const recallWork = String(
    (await callTool("bot_recall", { query: "Jira", bot: "default" }, chat.sessionID)).content,
  );
  assert.match(recallWork, /Memories \(1\):/);
  assert.match(recallWork, /Work prefers Jira/);

  // The default bot (outside Work's chat) cannot see Work's memory.
  const recallDefault = String((await callTool("bot_recall", { query: "Jira" }, "ses_other")).content);
  assert.equal(recallDefault, 'No memories for Muse match "Jira".');

  // Work's digest reflects its own memory only.
  const workDigest = String(host.sessions.get(chat.sessionID)?.instructions.get("bot.memory"));
  assert.match(workDigest, /Work prefers Jira/);

  // `bot_forget` is deliberately not registered for the model.
  assert.equal(host.tools.has("bot_forget"), false);
});

test("RPC handlers cover durable memory operations", async (t) => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  const rpc = host.rpcHandlers;
  const work = (await rpc.createBot({ name: "Work" })) as { bot: { id: string } };
  const chat = (await rpc.ensureChat({ id: work.bot.id })) as { sessionID: string };

  const saved = (await rpc.saveMemory({
    content: "Deploys go through Coolify",
    title: "Deploy policy",
    kind: "decision",
    topic: "deploy/policy",
    pinned: true,
    bot: work.bot.id,
  })) as { observation: { id: string; scope: string; kind: string; title: string; pinned?: boolean; revision: number } };
  const id = saved.observation.id;
  assert.match(id, /^mem_/);
  assert.equal(saved.observation.scope, "bot");
  assert.equal(saved.observation.kind, "decision");
  assert.equal(saved.observation.title, "Deploy policy");
  assert.equal(saved.observation.pinned, true);
  assert.equal(saved.observation.revision, 1);
  // Digest synced for Work's chat session (pinned section).
  assert.match(
    String(host.sessions.get(chat.sessionID)?.instructions.get("bot.memory")),
    /## Pinned\n- \[decision\] Deploy policy: Deploys go through Coolify/,
  );

  // Topic upsert via RPC returns the same observation with revision 2.
  const updated = (await rpc.saveMemory({
    content: "Deploys go through Dokku",
    topic: "deploy/policy",
    bot: work.bot.id,
  })) as { observation: { id: string; revision: number; kind: string; pinned?: boolean } };
  assert.equal(updated.observation.id, id);
  assert.equal(updated.observation.revision, 2);
  assert.equal(updated.observation.kind, "decision");
  assert.equal(updated.observation.pinned, true);

  // listMemory: previews, search, scope and kind filters.
  const listed = (await rpc.listMemory({ bot: work.bot.id })) as {
    observations: Array<{ id: string; title: string; preview: string; pinned?: boolean }>;
  };
  assert.equal(listed.observations.length, 1);
  assert.equal(listed.observations[0].id, id);
  // The topic upsert replaced the content and, without an explicit title, re-derived the title.
  assert.equal(listed.observations[0].title, "Deploys go through Dokku");
  assert.equal(listed.observations[0].preview, "Deploys go through Dokku");
  assert.equal(listed.observations[0].pinned, true);
  const searched = (await rpc.listMemory({ bot: work.bot.id, query: "dokku", kind: "decision" })) as {
    observations: Array<{ id: string }>;
  };
  assert.deepEqual(searched.observations.map((o) => o.id), [id]);
  const notFound = (await rpc.listMemory({ bot: work.bot.id, query: "nothing" })) as { observations: unknown[] };
  assert.deepEqual(notFound.observations, []);
  await assert.rejects(() => rpc.listMemory({ scope: "global" }), /Invalid memory scope "global"/);

  // getMemory: full observation or null.
  const got = (await rpc.getMemory({ id })) as { observation: { id: string; content: string; topicKey: string } };
  assert.equal(got.observation.id, id);
  assert.equal(got.observation.content, "Deploys go through Dokku");
  assert.equal(got.observation.topicKey, "deploy/policy");
  assert.deepEqual(await rpc.getMemory({ id: "mem_missing" }), { observation: null });

  // pinMemory toggles the flag (and unsets it).
  const unpinned = (await rpc.pinMemory({ id, pinned: false })) as { observation: { pinned?: boolean } };
  assert.equal(unpinned.observation.pinned, undefined);
  const repinned = (await rpc.pinMemory({ id, pinned: true })) as { observation: { pinned?: boolean } };
  assert.equal(repinned.observation.pinned, true);

  // shareMemory moves it to the shared bucket; other bots see it.
  const shared = (await rpc.shareMemory({ id })) as { observation: { id: string; scope: string } };
  assert.equal(shared.observation.id, id);
  assert.equal(shared.observation.scope, "shared");
  const defaultList = (await rpc.listMemory({ scope: "shared" })) as { observations: Array<{ id: string }> };
  assert.deepEqual(defaultList.observations.map((o) => o.id), [id]);
  // Work's digest no longer lists it as a bot recent entry but still shows pinned (shared+bot).
  assert.match(
    String(host.sessions.get(chat.sessionID)?.instructions.get("bot.memory")),
    /## Pinned\n- \[decision\] Deploys go through Dokku: Deploys go through Dokku/,
  );

  // memoryCount reflects bot + shared buckets.
  const workInfo = (await rpc.getBot({ id: work.bot.id })) as { bot: { memoryCount: number } };
  const defaultInfo = (await rpc.getBot({ id: "default" })) as { bot: { memoryCount: number } };
  assert.equal(workInfo.bot.memoryCount, 1);
  assert.equal(defaultInfo.bot.memoryCount, 1);

  // deleteMemory removes it from the shared bucket; missing id → false.
  assert.deepEqual(await rpc.deleteMemory({ id }), { deleted: true });
  assert.deepEqual(await rpc.deleteMemory({ id }), { deleted: false });
  assert.deepEqual(await rpc.getMemory({ id }), { observation: null });
  assert.equal(
    host.sessions.get(chat.sessionID)?.instructions.has("bot.memory"),
    false,
    "the digest instruction is removed once no memory remains",
  );
  assert.equal(((await rpc.getBot({ id: work.bot.id })) as { bot: { memoryCount: number } }).bot.memoryCount, 0);

  // saveMemory validation errors surface.
  await assert.rejects(() => rpc.saveMemory({ content: "   " }), /Memory content is required/);
  await assert.rejects(() => rpc.saveMemory({ content: "x", scope: "global" }), /Invalid memory scope "global"/);
});

test("the bot command replies in-session and falls back to prompt", async (t) => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  const command = host.commands.get("bot")!;

  await command.execute({ sessionID: "ses_chat", prompt: { text: "help" }, delivery: "steer" });
  assert.equal(host.synthetic.length, 1);
  assert.equal(host.synthetic[0].sessionID, "ses_chat");
  assert.match(host.synthetic[0].text, /Bot commands:/);
  assert.match(host.synthetic[0].text, /new <name> \[model\]/);

  await command.execute({ sessionID: "ses_chat", prompt: { text: "Summarize the repo" }, delivery: "steer" });
  assert.match(host.synthetic[1].text, /Queued bot task t_[^\s]+ for Muse: Summarize the repo/);
  await waitFor(
    () => (JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks"))) as Array<{ status: string }>)[0]?.status === "done",
    "command-submitted task to finish",
  );

  // When synthetic messages fail, the command falls back to a regular prompt.
  host.syntheticError = "synthetic unavailable";
  const syntheticBefore = host.synthetic.length;
  await command.execute({ sessionID: "ses_chat", prompt: { text: "remember I like tests" }, delivery: "steer" });
  assert.equal(host.synthetic.length, syntheticBefore);
  assert.ok(
    host.prompts.some(
      (entry) =>
        entry.sessionID === "ses_chat" &&
        /^Saved memory mem_[a-z0-9]+ for Muse \(note, bot\) — created\.$/.test(entry.text),
    ),
    "expected the reply to fall back to session.prompt",
  );
});

test("RPC handlers cover the v0.2 bot lifecycle and chat flow", async (t) => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  const rpc = host.rpcHandlers;

  // Settings view / status.
  const settings = (await rpc.getSettings({})) as { settings: Record<string, unknown> };
  assert.deepEqual(settings.settings, {
    name: "Muse",
    model: null,
    notify: true,
    paused: false,
    activeBotId: "default",
  });

  // Create a bot and inspect it.
  const created = (await rpc.createBot({
    name: "Work",
    model: "opencode-go/model-b#fast",
    system: "Be concise.",
    color: "#7c9cff",
    icon: "spark",
  })) as { bot: Record<string, unknown> };
  const workId = String(created.bot.id);
  assert.match(workId, /^b_/);
  assert.equal(created.bot.name, "Work");
  assert.equal(created.bot.model, "opencode-go/model-b#fast");
  assert.equal(created.bot.system, "Be concise.");
  assert.equal(created.bot.color, "#7c9cff");
  assert.equal(created.bot.icon, "spark");
  assert.equal(created.bot.active, false);
  assert.equal(created.bot.busy, false);
  assert.equal(created.bot.context, null);
  assert.equal(created.bot.sessionID, null);
  assert.equal(typeof created.bot.counts, "object");

  const bots = (await rpc.listBots({})) as { bots: Array<Record<string, unknown>> };
  assert.equal(bots.bots.length, 2);
  assert.equal(bots.bots.find((bot) => bot.id === "default")?.active, true);
  assert.equal(((await rpc.getBot({ id: workId })) as { bot: { name: string } }).bot.name, "Work");
  assert.deepEqual(await rpc.getBot({ id: "missing" }), { bot: null });

  // Ensure chat: creates once, reuses afterwards; bot record persists the session id.
  const chat = (await rpc.ensureChat({ id: workId })) as { sessionID: string; directory: string; created: boolean };
  assert.equal(chat.created, true);
  assert.equal(chat.directory, "/tmp/fake-project");
  const chatAgain = (await rpc.ensureChat({ id: workId })) as { sessionID: string; created: boolean };
  assert.equal(chatAgain.sessionID, chat.sessionID);
  assert.equal(chatAgain.created, false);
  assert.equal(host.sessions.get(chat.sessionID)?.instructions.get("bot.identity"), "You are Work. Be concise.");

  // updateBot: name change syncs identity; model change switches the chat model.
  const renamed = (await rpc.updateBot({ id: workId, name: "Ops" })) as { bot: { name: string } };
  assert.equal(renamed.bot.name, "Ops");
  assert.equal(host.sessions.get(chat.sessionID)?.instructions.get("bot.identity"), "You are Ops. Be concise.");
  await rpc.updateBot({ id: workId, model: "opencode-go/model-a" });
  assert.deepEqual(host.modelSwitches.at(-1), {
    sessionID: chat.sessionID,
    model: { providerID: "opencode-go", id: "model-a" },
  });
  const cleared = (await rpc.updateBot({ id: workId, model: null })) as { bot: { model: unknown } };
  assert.equal(cleared.bot.model, null);
  // updateBot icon: set, change, null clears; invalid values reject.
  const iconChanged = (await rpc.updateBot({ id: workId, icon: "bird-bolt" })) as { bot: { icon: unknown } };
  assert.equal(iconChanged.bot.icon, "bird-bolt");
  const iconChanged2 = (await rpc.updateBot({ id: workId, icon: "bolt" })) as { bot: { icon: unknown } };
  assert.equal(iconChanged2.bot.icon, "bolt");
  const iconKept = (await rpc.updateBot({ id: workId, name: "Ops" })) as { bot: { icon: unknown } };
  assert.equal(iconKept.bot.icon, "bolt");
  const iconCleared = (await rpc.updateBot({ id: workId, icon: null })) as { bot: { icon: unknown } };
  assert.equal(iconCleared.bot.icon, null);
  await assert.rejects(
    () => rpc.updateBot({ id: workId, icon: "rocket" }),
    /Invalid icon "rocket"\. Use one of: ovin, spark, bolt, code, leaf, orbit, shield, wrench, bird, bird-spark, bird-bolt, bird-code\./,
  );
  assert.deepEqual(await rpc.updateBot({ id: "missing", name: "X" }), { bot: null });

  // submitTask for the explicit bot → done in that bot's chat.
  const submitted = (await rpc.submitTask({ goal: "RPC task", title: "From RPC", bot: workId })) as {
    task: { id: string; botId: string; status: string; title: string };
  };
  assert.equal(submitted.task.botId, workId);
  assert.equal(submitted.task.title, "From RPC");
  await waitFor(
    () =>
      (JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks"))) as Array<{ id: string; status: string }>).find(
        (task) => task.id === submitted.task.id,
      )?.status === "done",
    "rpc task done",
  );
  const got = (await rpc.getTask({ id: submitted.task.id })) as {
    task: { status: string; result: string; sessionID: string; lastModel: string };
  };
  assert.equal(got.task.status, "done");
  assert.equal(got.task.sessionID, chat.sessionID);
  assert.equal(got.task.lastModel, "opencode-go/model-a");
  assert.equal(got.task.result, "Host reply from the bot.");
  assert.deepEqual(await rpc.getTask({ id: "nope" }), { task: null });

  const listed = (await rpc.listTasks({ status: "done", bot: "Ops" })) as { tasks: Array<{ id: string }> };
  assert.deepEqual(listed.tasks.map((task) => task.id), [submitted.task.id]);
  const listedDefault = (await rpc.listTasks({ bot: "default" })) as { tasks: unknown[] };
  assert.deepEqual(listedDefault.tasks, []);

  // listBots now shows session, context, counts and busy=false after the run.
  const afterRun = (await rpc.getBot({ id: workId })) as {
    bot: {
      sessionID: string;
      busy: boolean;
      counts: Record<string, number>;
      context: { messages: number; tokens: number; window: number; percent: number };
    };
  };
  assert.equal(afterRun.bot.sessionID, chat.sessionID);
  assert.equal(afterRun.bot.busy, false);
  assert.equal(afterRun.bot.counts.done, 1);
  assert.equal(afterRun.bot.context.messages, 2);
  assert.equal(afterRun.bot.context.tokens, 15);
  assert.equal(afterRun.bot.context.window, 150_000);
  assert.equal(afterRun.bot.context.percent, 15 / 150_000);

  // updateSettings: active bot validation + view reflects the active bot.
  await assert.rejects(() => rpc.updateSettings({ activeBotId: "Ghost" }), /Unknown bot/);
  const switched = (await rpc.updateSettings({ activeBotId: workId, paused: true })) as {
    settings: Record<string, unknown>;
  };
  assert.equal(switched.settings.activeBotId, workId);
  assert.equal(switched.settings.name, "Ops");
  assert.equal(switched.settings.paused, true);

  const queuedWhilePaused = (await rpc.submitTask({ goal: "stays queued" })) as { task: { id: string; botId: string } };
  assert.equal(queuedWhilePaused.task.botId, workId);
  const cancelled = (await rpc.cancelTask({ id: queuedWhilePaused.task.id })) as { task: { status: string } };
  assert.equal(cancelled.task.status, "cancelled");
  assert.deepEqual(await rpc.cancelTask({ id: "nope" }), { task: null });
  const retried = (await rpc.retryTask({ id: queuedWhilePaused.task.id })) as { task: { status: string } };
  assert.equal(retried.task.status, "queued");
  await rpc.updateSettings({ paused: false });
  await waitFor(
    () =>
      (JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks"))) as Array<{ id: string; status: string }>).find(
        (task) => task.id === queuedWhilePaused.task.id,
      )?.status === "done",
    "retried RPC task done",
  );
  assert.equal(host.prompts.length, 2);

  // deleteBot: removes the bot and reports success; missing → false.
  assert.deepEqual(await rpc.deleteBot({ id: workId }), { deleted: true });
  assert.deepEqual(await rpc.deleteBot({ id: workId }), { deleted: false });
  assert.equal(((await rpc.listBots({})) as { bots: unknown[] }).bots.length, 1);
  assert.equal(((await rpc.status({})) as { activeBotId: string }).activeBotId, "default");

  // Validation errors propagate as rejected promises (mapped to rpc.internal by the server).
  await assert.rejects(() => rpc.createBot({ name: "  " }), /Bot name cannot be empty/);
  await assert.rejects(
    () => rpc.createBot({ name: "Bad", icon: "rocket" }),
    /Invalid icon "rocket"\. Use one of: ovin, spark, bolt, code, leaf, orbit, shield, wrench, bird, bird-spark, bird-bolt, bird-code\./,
  );
  await assert.rejects(() => rpc.submitTask({ goal: "" }), /Task goal cannot be empty/);
});

test("bot_ask asks a target bot, waits for its reply and records delegation lineage from a bot chat", async (t) => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  const rpc = host.rpcHandlers;
  const work = (await rpc.createBot({ name: "Research", system: "Finds sources." })) as { bot: { id: string } };
  const museChat = (await rpc.ensureChat({ id: "default" })) as { sessionID: string };
  const workChat = (await rpc.ensureChat({ id: work.bot.id })) as { sessionID: string };
  const callTool = (name: string, input: unknown, sessionID: string) =>
    host.tools.get(name)!.execute(input, { sessionID });

  // Team directory is present in each bot chat and excludes self.
  const museTeam = String(host.sessions.get(museChat.sessionID)?.instructions.get("bot.team"));
  assert.match(museTeam, new RegExp(`- Research \\[id: ${work.bot.id}\\] — Finds sources\\.`));
  assert.doesNotMatch(museTeam, /Muse \[id: default\]/);
  const workTeam = String(host.sessions.get(workChat.sessionID)?.instructions.get("bot.team"));
  assert.match(workTeam, /- Muse \[id: default\] — general assistant/);

  // Seed a running caller task so lineage resolves parentTaskId.
  host.store.set("opencode-bot/tasks", [
    {
      id: "t_caller",
      botId: "default",
      title: "Caller work",
      goal: "Ask the researcher",
      status: "running",
      createdAt: 1,
      updatedAt: 1,
      attempts: 1,
      sessionID: museChat.sessionID,
    },
  ]);

  const reply = await callTool(
    "bot_ask",
    { bot: "Research", message: "Find the current API limits", title: "API limits" },
    museChat.sessionID,
  );
  const text = String(reply.content);
  const match = /^Reply from Research \((t_[^\s]+)\):\nHost reply from the bot\.$/.exec(text);
  assert.ok(match, `unexpected reply: ${text}`);
  const taskId = match[1];

  const tasks = JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks"))) as Array<Record<string, unknown>>;
  const delegated = tasks.find((task) => task.id === taskId);
  assert.ok(delegated);
  assert.equal(delegated.botId, work.bot.id);
  assert.equal(delegated.originSessionID, museChat.sessionID);
  assert.equal(delegated.fromBotId, "default");
  assert.equal(delegated.parentTaskId, "t_caller");
  assert.equal(delegated.title, "API limits");
  assert.match(String(delegated.goal), /^Delegated by bot Muse \(default\):\n\nFind the current API limits/);
  assert.match(String(delegated.goal), /reply is returned directly to that bot/);
  assert.equal(delegated.status, "done");

  // The target ran in its own persistent chat with the delegation context.
  const targetPrompt = host.prompts.find((entry) => entry.sessionID === workChat.sessionID);
  assert.ok(targetPrompt);
  assert.match(targetPrompt.text, /^Delegated by bot Muse \(default\):/);

  // A non-bot caller delegates without lineage fields and with an unprefixed goal.
  const fromHuman = String(
    (await callTool("bot_ask", { bot: work.bot.id, message: "Quick fact check" }, "ses_human")).content,
  );
  const humanMatch = /^Reply from Research \((t_[^\s]+)\):/.exec(fromHuman);
  assert.ok(humanMatch, `unexpected human reply: ${fromHuman}`);
  const allTasks = JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks"))) as Array<Record<string, unknown>>;
  const humanTask = allTasks.find((task) => task.id === humanMatch[1]);
  assert.ok(humanTask);
  assert.equal(humanTask.fromBotId, undefined);
  assert.equal(humanTask.parentTaskId, undefined);
  assert.equal(humanTask.originSessionID, "ses_human");
  assert.equal(humanTask.goal, "Quick fact check");
});

test("bot_task hand-off records lineage and a mixed bot_task -> bot_ask cycle is rejected", async (t) => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  const rpc = host.rpcHandlers;
  const work = (await rpc.createBot({ name: "Work" })) as { bot: { id: string } };
  const workChat = (await rpc.ensureChat({ id: work.bot.id })) as { sessionID: string };
  const museChat = (await rpc.ensureChat({ id: "default" })) as { sessionID: string };
  const callTool = (name: string, input: unknown, sessionID: string) =>
    host.tools.get(name)!.execute(input, { sessionID });

  // A running caller task on Muse gives the hand-off a parentTaskId.
  host.store.set("opencode-bot/tasks", [
    {
      id: "t_muse_caller",
      botId: "default",
      title: "Caller work",
      goal: "Coordinate research",
      status: "running",
      createdAt: 1,
      updatedAt: 1,
      attempts: 1,
      sessionID: museChat.sessionID,
    },
  ]);

  // Work's turn hangs so the delegated task stays running while we probe it.
  const waitControl: { release: (() => void) | null } = { release: null };
  host.session.wait = async (input: { sessionID: string }) => {
    if (input.sessionID === workChat.sessionID) {
      await new Promise<void>((resolve) => {
        waitControl.release = resolve;
      });
      return;
    }
  };

  // A --bot_task--> B (Muse hands off to Work).
  const queued = await callTool("bot_task", { goal: "Research API limits", bot: "Work" }, museChat.sessionID);
  const text = String(queued.content);
  const match = /Queued bot task (t_[^\s]+) for Work \(queued\): Research API limits/.exec(text);
  assert.ok(match, `unexpected reply: ${text}`);
  const workTaskId = match[1];
  await waitFor(() => waitControl.release !== null, "Work task parked");

  const tasks = JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks"))) as Array<Record<string, unknown>>;
  const handedOff = tasks.find((task) => task.id === workTaskId);
  assert.ok(handedOff);
  assert.equal(handedOff.botId, work.bot.id);
  assert.equal(handedOff.fromBotId, "default");
  assert.equal(handedOff.parentTaskId, "t_muse_caller");
  assert.equal(handedOff.status, "running");
  assert.equal(handedOff.goal, "Research API limits");
  assert.equal(handedOff.originSessionID, museChat.sessionID);

  // B --bot_ask--> A would close the cycle Muse -> Work -> Muse.
  const cycle = String(
    (await callTool("bot_ask", { bot: "Muse", message: "Ask Muse back" }, workChat.sessionID)).content,
  );
  assert.match(cycle, /^Error: Refusing to delegate to "Muse": cycle detected/);

  // The rejected bot_ask queued no task (only the seed + the hand-off exist).
  const afterCycle = JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks"))) as unknown[];
  assert.equal(afterCycle.length, 2);

  await rpc.cancelTask({ id: workTaskId });
  waitControl.release?.();
});

test("bot_ask rejects self-delegation, cycles and unknown bots", async (t) => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  const rpc = host.rpcHandlers;
  const work = (await rpc.createBot({ name: "Work" })) as { bot: { id: string } };
  const workChat = (await rpc.ensureChat({ id: work.bot.id })) as { sessionID: string };
  const call = (input: unknown, sessionID = workChat.sessionID) =>
    host.tools.get("bot_ask")!.execute(input, { sessionID });

  // Missing fields.
  assert.equal(String((await call({ bot: "Work" })).content), "Error: message cannot be empty.");
  assert.equal(String((await call({ message: "hi" })).content), "Error: bot is required.");

  // Unknown target.
  assert.equal(
    String((await call({ bot: "Ghost", message: "hi" })).content),
    'Error: Unknown bot "Ghost". Use /bot bots to list bots.',
  );

  // Self-delegation from the bot's own chat.
  assert.match(
    String((await call({ bot: work.bot.id, message: "talk to yourself" })).content),
    /Error: Refusing to delegate to "Work": a bot cannot delegate to itself\./,
  );

  // Cycle: the caller's running task already came from the target bot.
  host.store.set("opencode-bot/tasks", [
    {
      id: "t_running_work",
      botId: work.bot.id,
      title: "Running",
      goal: "goal",
      status: "running",
      createdAt: 1,
      updatedAt: 1,
      attempts: 1,
      sessionID: workChat.sessionID,
      fromBotId: "default",
    },
  ]);
  assert.match(
    String((await call({ bot: "Muse", message: "loop back" })).content),
    /Error: Refusing to delegate to "Muse": cycle detected/,
  );

  // The rejected calls never queued a task (only the seeded running task exists).
  const tasks = JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks"))) as unknown[];
  assert.equal(tasks.length, 1);
});

test("bot_ask formats failed and cancelled target tasks", async (t) => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  const rpc = host.rpcHandlers;
  const work = (await rpc.createBot({ name: "Work" })) as { bot: { id: string } };
  const workChat = (await rpc.ensureChat({ id: work.bot.id })) as { sessionID: string };
  const callTool = (input: unknown, sessionID = "ses_human") =>
    host.tools.get("bot_ask")!.execute(input, { sessionID });

  // Failed target task.
  const originalPrompt = host.session.prompt;
  let failTarget = true;
  host.session.prompt = async (input: { sessionID: string; text: string; id?: string; delivery?: string; metadata?: unknown }) => {
    if (failTarget && input.sessionID === workChat.sessionID) throw new Error("provider unavailable");
    return originalPrompt.call(host.session, input);
  };
  const failed = String((await callTool({ bot: "Work", message: "will fail" })).content);
  assert.match(failed, /^Error: Work's task t_[^\s]+ failed: provider unavailable$/);
  failTarget = false;

  // Cancelled target task: the target turn hangs until the task is cancelled.
  const waitControl: { release: (() => void) | null } = { release: null };
  host.session.wait = async (input: { sessionID: string }) => {
    if (input.sessionID === workChat.sessionID) {
      await new Promise<void>((resolve) => {
        waitControl.release = resolve;
      });
      return;
    }
  };
  const originalInterrupt = host.session.interrupt;
  host.session.interrupt = async (input: { sessionID: string }) => {
    const result = await originalInterrupt.call(host.session, input);
    waitControl.release?.();
    return result;
  };

  const askPromise = callTool({ bot: "Work", message: "cancel me" });
  await waitFor(() => waitControl.release !== null, "target turn parked");
  const runningTasks = JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks"))) as Array<{
    id: string;
    botId: string;
    status: string;
  }>;
  const running = runningTasks.find((task) => task.botId === work.bot.id && task.status === "running");
  assert.ok(running, "expected the target task to be running");
  await rpc.cancelTask({ id: running.id });
  const cancelled = String((await askPromise).content);
  assert.match(cancelled, new RegExp(`Task ${running.id} for Work was cancelled before it could reply\\.`));
});

test("bot_ask timeout returns the task id without cancelling the still-running task", async (t) => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  const rpc = host.rpcHandlers;
  const work = (await rpc.createBot({ name: "Slow" })) as { bot: { id: string } };
  const workChat = (await rpc.ensureChat({ id: work.bot.id })) as { sessionID: string };
  const waitControl: { release: (() => void) | null } = { release: null };
  host.session.wait = async (input: { sessionID: string }) => {
    if (input.sessionID === workChat.sessionID) {
      await new Promise<void>((resolve) => {
        waitControl.release = resolve;
      });
      return;
    }
  };

  const started = Date.now();
  const reply = await host.tools.get("bot_ask")!.execute(
    { bot: "Slow", message: "Take your time", timeoutMs: 1000 },
    { sessionID: "ses_human" },
  );
  const elapsed = Date.now() - started;
  const text = String(reply.content);
  const match = /Task (t_[^\s]+) for Slow is still running/.exec(text);
  assert.ok(match, `unexpected timeout reply: ${text}`);
  assert.match(text, /keeps running/);
  assert.match(text, new RegExp(`bot_tasks action=get id=${match[1]}`));
  assert.match(text, /result will be posted to this chat/);
  assert.ok(elapsed >= 950, `expected the wait to last about 1s (got ${elapsed}ms)`);

  const tasks = JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks"))) as Array<Record<string, unknown>>;
  const pending = tasks.find((entry) => entry.id === match[1]);
  assert.ok(pending);
  assert.equal(pending.status, "running");
  assert.equal(host.interrupts.length, 0, "timeout must not cancel or interrupt the task");
  assert.ok(waitControl.release !== null);

  // Clean up the still-running task.
  await rpc.cancelTask({ id: match[1] });
  waitControl.release?.();
  await waitFor(() => {
    const list = JSON.parse(JSON.stringify(host.store.get("opencode-bot/tasks"))) as Array<Record<string, unknown>>;
    return list.find((entry) => entry.id === match[1])?.status === "cancelled";
  }, "timed-out task cancelled");
});

test("cleanup stops the engine, disposes the runtime and every registration", async () => {
  const { host, cleanup } = await setupHost({ name: "Muse" });
  await cleanup();
  assert.equal(host.disposed.agent, 1);
  assert.equal(host.disposed.tool, 1);
  assert.equal(host.disposed.command, 1);
  assert.equal(host.disposed.rpc, 1);
  assert.equal(host.disposed.permission, 1);
  // Lease released on stop.
  const lease = JSON.parse(JSON.stringify(host.store.get("opencode-bot/leader"))) as { until: number };
  assert.equal(lease.until, 0);
});

// ----- local vault integration ---------------------------------------------

test("plugin local vault: /bot vault add, env secret, permission approval, local HTTP request and redaction", async (t) => {
  const envName = `BOT_VAULT_PLUGIN_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
  const secret = 's3cr3t-"quoted"\\slash';
  process.env[envName] = secret;
  t.after(() => {
    delete process.env[envName];
  });

  const server = await startHttpServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        received: true,
        echo: secret,
        escaped: JSON.stringify(secret).slice(1, -1),
      }),
    );
  });
  t.after(async () => {
    await server.close();
  });

  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  assert.deepEqual(host.permissionHookCalls, ["evaluate"]);

  const command = host.commands.get("bot")!;
  assert.match(command.description ?? "", /Manage bots/);
  await command.execute({
    sessionID: "ses_cmd",
    prompt: { text: `vault add LocalAPI bearer ${server.origin} env:${envName}` },
    delivery: "steer",
  });
  const addReply = host.synthetic.at(-1)?.text ?? "";
  assert.match(addReply, /^Created local vault credential lv_[A-Za-z0-9_-]+ "LocalAPI" \(bearer/);
  assert.match(addReply, new RegExp(`source: env:${envName}`));
  assert.ok(!addReply.includes(secret));

  const tool = host.tools.get("bot_vault_use")!;
  const result = await tool.execute(
    {
      url: `${server.origin}/v1/items?x=1`,
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Trace": "abc" },
      body: '{"name":"widget"}',
      purpose: "Create a widget",
      credential: "LocalAPI",
    },
    { sessionID: "ses_caller", messageID: "msg_1", id: "call_1" },
  );

  // The local HTTP server received the authenticated request.
  assert.equal(server.requests.length, 1);
  const received = server.requests[0];
  assert.equal(received.method, "POST");
  assert.equal(received.url, "/v1/items?x=1");
  assert.equal(received.headers.authorization, `Bearer ${secret}`);
  assert.equal(received.headers["content-type"], "application/json");
  assert.equal(received.headers["x-trace"], "abc");
  assert.equal(received.body, '{"name":"widget"}');

  // Only the sanitized result reaches the model, with secrets redacted.
  const parsed = JSON.parse(String(result.content)) as Record<string, unknown>;
  assert.deepEqual(Object.keys(parsed).sort(), ["body", "ok", "status"]);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.status, 200);
  const body = String(parsed.body);
  assert.match(body, /"received":true/);
  assert.match(body, /\[redacted\]/);
  assert.ok(!body.includes(secret));
  assert.ok(!body.includes(JSON.stringify(secret).slice(1, -1)));
  assert.ok(!String(result.content).includes(envName));

  // Permission assert receives sanitized metadata and no save/message fields.
  assert.equal(host.permissionAssertCalls.length, 1);
  const assertInput = host.permissionAssertCalls[0];
  assert.equal(assertInput.sessionID, "ses_caller");
  assert.equal(assertInput.action, "bot.vault.use");
  assert.deepEqual(assertInput.resources, [`POST ${server.origin}/v1/items?x=1`]);
  assert.deepEqual(assertInput.source, { type: "tool", messageID: "msg_1", id: "call_1" });
  assert.equal("save" in assertInput, false);
  assert.equal("message" in assertInput, false);
  const metadata = assertInput.metadata as Record<string, unknown>;
  assert.match(String(metadata.requestId), /^lvreq_/);
  assert.equal(metadata.method, "POST");
  assert.equal(metadata.url, `${server.origin}/v1/items?x=1`);
  assert.equal(metadata.purpose, "Create a widget");
  assert.equal(metadata.credential, "LocalAPI");
  assert.equal(metadata.credentialKind, "bearer");
  assert.deepEqual(metadata.origins, [server.origin]);
  assert.deepEqual(metadata.headersPreview, { "Content-Type": "application/json", "X-Trace": "abc" });
  assert.equal(metadata.bodyPreview, '{"name":"widget"}');
  assert.equal("source" in metadata, false);
  const metadataText = JSON.stringify(metadata);
  assert.ok(!metadataText.includes(secret));
  assert.ok(!metadataText.includes(envName));
  assert.ok(!metadataText.includes("env:"));

  // The evaluate hook forces `ask` (starting from default allow) and builds the prompt message.
  assert.equal(host.permissionEvaluations.length, 1);
  const evaluation = host.permissionEvaluations[0];
  assert.equal(evaluation.effect, "ask");
  const message = String(evaluation.message);
  assert.match(message, /Local vault request: POST/);
  assert.match(message, /Purpose: Create a widget/);
  assert.match(message, /Credential: LocalAPI \(bearer, local vault\)/);
  assert.match(message, /Allowed origins:/);
  assert.match(message, /Headers preview: .*Content-Type/);
  assert.match(message, /Body preview: .*"name":"widget"/);
  assert.match(message, /credential secret is never shown to the model/);
  assert.ok(!message.includes(secret));
  assert.ok(!message.includes(envName));
  assert.ok(!message.includes("env:"));
  for (const callback of host.permissionHookCallbacks.get("evaluate") ?? []) {
    const otherEvaluation: Record<string, unknown> = { action: "other.tool", effect: "allow" };
    await callback(otherEvaluation);
    assert.equal(otherEvaluation.effect, "allow");
    assert.equal(otherEvaluation.message, undefined);
  }

  // The secret never appears in KV, audit, synthetic messages or RPC events.
  const storeText = JSON.stringify([...host.store.entries()]);
  assert.ok(!storeText.includes(secret));
  assert.match(storeText, new RegExp(`"name":"${envName}"`));
  const audit = host.store.get("opencode-bot/vault/audit") as Array<Record<string, unknown>>;
  const useEntry = audit.at(-1);
  assert.ok(useEntry);
  assert.equal(useEntry.action, "use");
  assert.equal(useEntry.status, 200);
  assert.equal(useEntry.origin, server.origin);
  assert.equal(useEntry.url, undefined);
  assert.ok(!JSON.stringify(audit).includes(secret));
  assert.ok(!JSON.stringify(audit).includes("x=1"));
  assert.equal(host.rpcEvents.length, 0);
  for (const message of host.synthetic) {
    assert.ok(!message.text.includes(secret));
  }
  for (const prompt of host.prompts) {
    assert.ok(!prompt.text.includes(secret));
  }
  assert.ok(!JSON.stringify(host.synthetic).includes(secret));
  assert.ok(!JSON.stringify(host.prompts).includes(secret));
});

test("plugin local vault: permission denial returns ok:false and sends no HTTP request", async (t) => {
  const envName = `BOT_VAULT_DENY_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
  const secret = "deny-secret-value";
  process.env[envName] = secret;
  t.after(() => {
    delete process.env[envName];
  });

  const server = await startHttpServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.end("must not be called");
  });
  t.after(async () => {
    await server.close();
  });

  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  await host.commands.get("bot")!.execute({
    sessionID: "ses_cmd",
    prompt: { text: `vault add DenyAPI bearer ${server.origin} env:${envName}` },
    delivery: "steer",
  });
  host.permissionAssertError = "User denied the vault request.";

  const result = await host.tools.get("bot_vault_use")!.execute(
    {
      url: `${server.origin}/v1/items`,
      method: "GET",
      purpose: "Should not execute",
    },
    { sessionID: "ses_caller" },
  );
  assert.deepEqual(JSON.parse(String(result.content)), {
    ok: false,
    error: "User denied the vault request.",
  });
  assert.equal(server.requests.length, 0);
  assert.equal(host.permissionAssertCalls.length, 1);
  assert.equal(host.permissionAssertCalls[0].action, "bot.vault.use");
  assert.equal("message" in host.permissionAssertCalls[0], false);
  assert.equal(host.permissionEvaluations.length, 1);
  assert.equal(host.permissionEvaluations[0].effect, "ask");
  assert.ok(!JSON.stringify(host.permissionEvaluations).includes(secret));
  assert.ok(!JSON.stringify(host.permissionAssertCalls).includes(secret));
  const storeText = JSON.stringify([...host.store.entries()]);
  assert.ok(!storeText.includes(secret));
  const audit = host.store.get("opencode-bot/vault/audit") as Array<Record<string, unknown>>;
  const denyEntry = audit.at(-1);
  assert.ok(denyEntry);
  assert.equal(denyEntry.action, "deny");
  assert.equal(denyEntry.ok, false);
  assert.ok(!JSON.stringify(audit).includes(secret));
  assert.equal(host.rpcEvents.length, 0);
});

test("plugin local vault: non-matching or unknown local credentials fall back to the Desktop event flow", async (t) => {
  const envName = `BOT_VAULT_FALLBACK_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
  const secret = "fallback-secret-value";
  process.env[envName] = secret;
  t.after(() => {
    delete process.env[envName];
  });

  const { host, cleanup } = await setupHost({ name: "Muse" });
  t.after(cleanup);
  await host.commands.get("bot")!.execute({
    sessionID: "ses_cmd",
    prompt: { text: `vault add LocalOnly bearer https://local-only.example.com env:${envName}` },
    delivery: "steer",
  });
  const tool = host.tools.get("bot_vault_use")!;
  assert.equal(host.rpcEvents.length, 0);

  // No local credential is allowed for this origin: emit vaultRequest to Desktop.
  const first = tool.execute(
    { url: "https://api.example.com/v1/items", purpose: "Desktop fallback" },
    { sessionID: "ses_caller" },
  );
  await waitFor(() => host.rpcEvents.length === 1, "vaultRequest event");
  const firstEvent = host.rpcEvents[0].data as Record<string, unknown>;
  assert.equal(host.rpcEvents[0].name, "vaultRequest");
  assert.equal(firstEvent.url, "https://api.example.com/v1/items");
  assert.equal(firstEvent.method, "GET");
  assert.deepEqual(
    await host.rpcHandlers.completeVaultRequest({
      requestId: firstEvent.requestId,
      approved: true,
      status: 200,
      bodyText: "desktop-result",
    }),
    { accepted: true },
  );
  assert.deepEqual(JSON.parse(String((await first).content)), {
    ok: true,
    status: 200,
    body: "desktop-result",
  });

  // Unknown local credential hint also falls back to Desktop.
  const second = tool.execute(
    {
      url: "https://local-only.example.com/v1/items",
      purpose: "Desktop credential hint",
      credential: "Desktop Credential",
    },
    { sessionID: "ses_caller" },
  );
  await waitFor(() => host.rpcEvents.length === 2, "second vaultRequest event");
  const secondEvent = host.rpcEvents[1].data as Record<string, unknown>;
  assert.equal(secondEvent.credential, "Desktop Credential");
  assert.deepEqual(
    await host.rpcHandlers.completeVaultRequest({
      requestId: secondEvent.requestId,
      approved: false,
      error: "User denied the request.",
    }),
    { accepted: true },
  );
  assert.deepEqual(JSON.parse(String((await second).content)), {
    ok: false,
    error: "User denied the request.",
  });
  assert.equal(host.permissionAssertCalls.length, 0);
  assert.ok(!JSON.stringify(host.rpcEvents).includes(secret));
});

test("plugin local vault: permission hook registration failure fails closed for local credentials", async (t) => {
  const envName = `BOT_VAULT_NO_HOOK_${process.pid}_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
  const secret = "no-hook-secret-value";
  process.env[envName] = secret;
  t.after(() => {
    delete process.env[envName];
  });

  const server = await startHttpServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/plain" });
    response.end("must not be called");
  });
  t.after(async () => {
    await server.close();
  });

  const { host, cleanup } = await setupHost({ name: "Muse" }, (candidate) => {
    candidate.permissionHookError = "permission hooks unavailable";
  });
  t.after(cleanup);
  await host.commands.get("bot")!.execute({
    sessionID: "ses_cmd",
    prompt: { text: `vault add LocalNoHook bearer ${server.origin} env:${envName}` },
    delivery: "steer",
  });

  const result = await host.tools.get("bot_vault_use")!.execute(
    { url: `${server.origin}/v1/items`, purpose: "No hook" },
    { sessionID: "ses_caller" },
  );
  const parsed = JSON.parse(String(result.content)) as { ok: boolean; error: string };
  assert.equal(parsed.ok, false);
  assert.match(parsed.error, /approval is unavailable/);
  assert.match(parsed.error, /OpenCode Desktop|update OpenCode/);
  assert.ok(!parsed.error.includes(secret));
  assert.equal(host.permissionAssertCalls.length, 0);
  assert.equal(server.requests.length, 0);
  assert.equal(host.rpcEvents.length, 0);
  assert.ok(!JSON.stringify([...host.store.entries()]).includes(secret));
});
