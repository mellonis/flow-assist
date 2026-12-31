// A minimal MCP client — enough to list a server's tools and call them, JSON-RPC 2.0,
// over both MCP eras. One connection speaks one era: `connect()` sends a probe in the
// modern shape (`server/discover` with the `_meta` block and the modern headers) and
// takes the answer for the era it names; anything else is a legacy server, which then
// goes through `initialize` → `notifications/initialized`. After either, requests carry
// what their era asks of them: on modern the `_meta` block and `Mcp-Method`/`Mcp-Name`,
// with no session; on legacy the session id the server hands out in `Mcp-Session-Id`.
//
// The protocol is written once (`createProtocol`) over a transport that only moves
// messages: it sends one and, for a request, hands back the message that answers it.
// Two transports exist. Streamable HTTP lives here: a response may come back as plain
// JSON or as an SSE stream. stdio — a server started as a command — lives in `stdio.ts`,
// with the child process it owns; it sends the same `_meta` in the params and has no
// headers.
//
// No SDK: the official one brings a web server stack along (express, hono, jose, ajv…)
// for a client that needs a few POSTs. Not here (yet): OAuth, resources, prompts.
//
// `fetch` is injected — the tests run against a fake with no network.

import { DEFAULT_EXTENSIONS, PROTOCOL_LEGACY, PROTOCOL_MODERN, declaredExtensions, type Era, type McpExtensions } from './extensions.ts';
import { isHeaderMismatch, paramHeaders, toolParams, type ParamSpec } from './params.ts';
import { pollInterval, taskFailed, taskNeedsInput, taskStillWorking, TASK_CANCELLED, TOOL_NEEDS_INPUT, type TaskInfo } from './tasks.ts';
import { realTimers, type Timers } from './timers.ts';

// The version a legacy handshake asks for (`PROTOCOL_LEGACY`, the era's own number).
export const PROTOCOL_VERSION = PROTOCOL_LEGACY;

export type McpTool = {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string };
};
export type McpContent =
  | { type: 'text'; text: string }
  | { type: 'image' | 'audio'; mimeType?: string; data?: string }
  | { type: 'resource'; resource?: { uri?: string; text?: string; mimeType?: string } }
  | { type: 'resource_link'; uri?: string; name?: string }
  | { type: string; [k: string]: unknown };
export type McpCallResult = { content?: McpContent[]; structuredContent?: unknown; isError?: boolean };
// A `resources/read` result as this client reads it: the content items, text or base64.
export type ResRead = { contents?: Array<{ uri?: string; text?: string; blob?: string }> };

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
// What a Streamable HTTP client takes: its address and headers, the fetch it speaks
// through, and every `ProtocolOptions` field beside them.
export interface McpClientOptions extends ProtocolOptions {
  url: string;
  headers?: Record<string, string>;
  fetch?: Fetcher;
}

// `status` — the HTTP status a server answered with; `lost` — the connection itself
// failed (a network error, a server process gone); `timeout` — no answer in time; `rpc`
// — the server answered, with a JSON-RPC error; `code` and `data` — that error's own
// number and payload (`-32022`'s `supported` list, `-32020`'s header mismatch). What the
// plugin takes for a drop, what sends it to ask the server whether it is there, and what
// it takes for the token, is read from these (servers.ts).
export class McpError extends Error {
  status?: number;
  lost?: boolean;
  timeout?: boolean;
  rpc?: boolean;
  code?: number;
  data?: unknown;
  constructor(message: string, info: { status?: number; lost?: boolean; timeout?: boolean; rpc?: boolean; code?: number; data?: unknown } = {}) {
    super(message);
    if (info.status !== undefined) this.status = info.status;
    if (info.lost) this.lost = true;
    if (info.timeout) this.timeout = true;
    if (info.rpc) this.rpc = true;
    if (info.code !== undefined) this.code = info.code;
    if (info.data !== undefined) this.data = info.data;
  }
}

// The JSON-RPC error a message carries, as the one McpError the plugin reads errors
// from. `status` when it arrived under a non-2xx HTTP status.
function rpcError(error: { code?: unknown; message?: unknown; data?: unknown }, status?: number): McpError {
  const code = typeof error.code === 'number' ? error.code : undefined;
  const message = typeof error.message === 'string' ? error.message : 'error';
  return new McpError(`${message}${code !== undefined ? ` (${code})` : ''}`, {
    rpc: true,
    ...(status !== undefined ? { status } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(error.data !== undefined ? { data: error.data } : {}),
  });
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

// The JSON-RPC error object a non-2xx body carries, or undefined when the body is
// something else (a gateway's page, a proxy's words) — that keeps `HTTP <status>: <text>`.
function bodyRpcError(text: string): { code?: unknown; message?: unknown; data?: unknown } | undefined {
  if (!text.trim().startsWith('{')) return undefined;
  try {
    const body = JSON.parse(text) as { error?: unknown };
    return isRecord(body.error) ? body.error : undefined;
  } catch { return undefined; }
}

// The server's `instructions`, kept whole up to this many code points — cut never
// splits a surrogate pair, matching the cap other pieces of text the model sees use
// (`docs/plugins.md`, results). The rest is said, not silently dropped.
const MAX_INSTRUCTIONS = 2_000;

// Trimmed, and capped by code points with a note when it does not fit — nothing else:
// the app's own framing and control characters are taken out where the model actually
// reads it (`ToolGroup.description`, `src/assistant/tool-loading.ts`'s
// `sanitizeGroupDescription`), the one place every group's description passes through,
// not here, where a plugin loaded from source has no host module to call.
function capInstructions(raw: string): string {
  const trimmed = raw.trim();
  const cps = Array.from(trimmed);
  if (cps.length <= MAX_INSTRUCTIONS) return trimmed;
  return `${cps.slice(0, MAX_INSTRUCTIONS).join('')}\n… (${cps.length - MAX_INSTRUCTIONS} more characters not shown)`;
}

// What the protocol needs of a transport: send one JSON-RPC message and, when it is a
// request (`expectResponse`), resolve with the raw message answering it — the protocol
// unwraps `result` / `error` itself. A transport rejects with an McpError: `no answer in
// N ms` when the time ran out, or its own words when the line is down.
// `headers` are the modern era's (HTTP puts them on the POST; a transport with no headers
// ignores them), and their presence is what tells the transport the request is a modern
// one — a legacy request carries none.
export interface McpTransport {
  send(message: { jsonrpc: '2.0'; id?: number; method: string; params?: unknown }, expectResponse: boolean, timeoutMs: number, headers?: Record<string, string>): Promise<unknown>;
  // Lets go of the connection. HTTP has nothing to let go of; stdio stops its process.
  close(): void;
}

export interface ProtocolOptions {
  // Per request: `connectTimeoutMs` for the probe, the handshake and the tool list (the
  // app waits for them at start — a closed IDE must not hold it up), `timeoutMs` for a
  // tool call (an IDE running the tests takes its time).
  connectTimeoutMs?: number;
  timeoutMs?: number;
  clientVersion?: string;
  // Which extensions the client declares to the servers; the clean defaults
  // (`DEFAULT_EXTENSIONS`) when absent.
  extensions?: McpExtensions;
  // A line the client has to say about something it met on a connection (a tool whose
  // annotation is bad, say). The caller puts its own prefix on it.
  onNote?: (line: string) => void;
  // The clock and the timers a task poll waits on; `realTimers` when absent.
  timers?: Timers;
}

// What `connect()` settled a connection on: the era, the version it speaks, the server's
// own name and version when it gave them, its guidance, and the `capabilities.extensions`
// map it advertised.
export type ConnectInfo = {
  era: Era;
  protocolVersion: string;
  serverName?: string;
  serverVersion?: string;
  instructions?: string;
  extensions: Record<string, unknown>;
};

// The JSON-RPC `-32022` a modern server refuses a version it does not speak with; its
// `data.supported` names the versions it does.
const VERSION_MISMATCH = -32022;

// The `_meta` keys the modern era reads: the version, the client's capabilities and its
// identity, all on every request; and the server's identity on any result.
const META = {
  version: 'io.modelcontextprotocol/protocolVersion',
  capabilities: 'io.modelcontextprotocol/clientCapabilities',
  client: 'io.modelcontextprotocol/clientInfo',
  server: 'io.modelcontextprotocol/serverInfo',
} as const;

// What a server's result says about itself: the legacy result carries `serverInfo` and
// the capabilities at the top level, a modern one in `_meta`.
function readResult(result: unknown): { serverName?: string; serverVersion?: string; instructions?: string; extensions: Record<string, unknown> } {
  const r = isRecord(result) ? result : {};
  const meta = isRecord(r._meta) ? r._meta : {};
  const info = isRecord(r.serverInfo) ? r.serverInfo : isRecord(meta[META.server]) ? meta[META.server] as Record<string, unknown> : undefined;
  const instructions = typeof r.instructions === 'string' && r.instructions.trim() ? capInstructions(r.instructions) : undefined;
  const capabilities = isRecord(r.capabilities) ? r.capabilities : undefined;
  return {
    ...(typeof info?.name === 'string' ? { serverName: info.name } : {}),
    ...(typeof info?.version === 'string' ? { serverVersion: info.version } : {}),
    ...(instructions ? { instructions } : {}),
    extensions: isRecord(capabilities?.extensions) ? capabilities.extensions : {},
  };
}

// Which parameter of a request a modern server routes it by — the `Mcp-Name` header
// (SEP-2243). A method absent from this table carries no `Mcp-Name`, whatever its params
// hold: a `name` on `tools/list` is a tool's own word, never a routing key.
export const MCP_NAME_PARAM: Record<string, 'name' | 'uri' | 'taskId'> = {
  'tools/call': 'name',
  'events/poll': 'name',
  'resources/read': 'uri',
  'tasks/get': 'taskId',
  'tasks/cancel': 'taskId',
};

// The value of `Mcp-Name` for one request, or undefined when the method carries none.
export function mcpName(method: string, params: unknown): string | undefined {
  const key = Object.hasOwn(MCP_NAME_PARAM, method) ? MCP_NAME_PARAM[method] : undefined;
  if (!key || !isRecord(params)) return undefined;
  return typeof params[key] === 'string' ? params[key] : undefined;
}

// The protocol over a transport. `onEra` hears what `connect()` settled on, for a
// transport that has to carry it (HTTP's headers and the session it keeps).
export function createProtocol(transport: McpTransport, opts: ProtocolOptions, onEra?: (info: ConnectInfo) => void) {
  const callTimeoutMs = opts.timeoutMs ?? 60_000;
  const connectTimeoutMs = opts.connectTimeoutMs ?? 1_500;
  const ext = opts.extensions ?? DEFAULT_EXTENSIONS;
  const timers = opts.timers ?? realTimers;
  const clientInfo = () => ({ name: 'flow-assist', version: opts.clientVersion ?? '0' });
  let nextId = 1;
  // A connection's era is a fact `connect()` establishes; until it does, and whenever the
  // probe says otherwise, the connection speaks the legacy era.
  let era: Era = 'legacy';
  let version = PROTOCOL_VERSION;
  // What each tool's `inputSchema` mirrors into `Mcp-Param-*`, from the connection's last
  // `tools/list`; a tool absent from the map sends no parameter headers.
  let paramSpecs = new Map<string, ParamSpec[]>();
  // Tools a modern connection has already reported as excluded, so the line is said once
  // per tool per connection, not on every `listTools`.
  const excluded = new Set<string>();

  const modernMeta = (at: string) => ({
    [META.version]: at,
    [META.capabilities]: { extensions: declaredExtensions(ext, 'modern') },
    [META.client]: clientInfo(),
  });

  // `Mcp-Name` — the one parameter a modern server routes a request by, chosen by the
  // method's own entry in `MCP_NAME_PARAM` — never by which keys the params happen to hold.
  const modernHeaders = (method: string, params: unknown): Record<string, string> => {
    const name = mcpName(method, params);
    return { 'MCP-Protocol-Version': version, 'Mcp-Method': method, ...(name !== undefined ? { 'Mcp-Name': name } : {}) };
  };

  // One message out, in the shape its era asks for: a modern one carries the `_meta`
  // block in its params and the modern headers; a legacy one is sent as it stands.
  const send = (method: string, params: unknown, expectResponse: boolean, timeoutMs: number, extraHeaders?: Record<string, string>) => {
    const modern = era === 'modern';
    const withMeta = modern ? { ...(isRecord(params) ? params : {}), _meta: modernMeta(version) } : params;
    const message = { jsonrpc: '2.0' as const, ...(expectResponse ? { id: nextId++ } : {}), method, ...(withMeta === undefined ? {} : { params: withMeta }) };
    // On modern the method's headers and the call's own `Mcp-Param-*` travel together; a
    // legacy request carries no headers at all.
    const headers = modern ? { ...modernHeaders(method, params), ...(extraHeaders ?? {}) } : undefined;
    return transport.send(message, expectResponse, timeoutMs, headers);
  };

  async function request(method: string, params: unknown, timeoutMs: number, extraHeaders?: Record<string, string>): Promise<unknown> {
    const raw = await send(method, params, true, timeoutMs, extraHeaders);
    const message = raw as { id?: unknown; result?: unknown; error?: { code?: number; message?: string; data?: unknown } } | undefined;
    // A JSON-RPC reply is an object carrying `result` or `error` (its `id` only says
    // which request it answers). Anything else — an `{ id }`-only body, a null error, a
    // bare string, a batch array — is not an MCP answer at all. Taking its missing
    // `result` for an empty success is how a handshake with some other server's protocol
    // reads as "connected, 0 tools". The failure names what arrived.
    if (!isRecord(message)) {
      throw new McpError(`not a JSON-RPC answer to ${method}: ${JSON.stringify(raw).slice(0, 120)}`, { rpc: true });
    }
    if (message.error) throw rpcError(message.error);
    if (!('result' in message)) {
      throw new McpError(`not a JSON-RPC answer to ${method}: ${JSON.stringify(raw).slice(0, 120)}`, { rpc: true });
    }
    return message.result;
  }
  const notify = (method: string) => send(method, undefined, false, connectTimeoutMs);

  // The probe: `server/discover` in the modern shape, whatever era the connection turns
  // out to speak. `modern` — a result naming a version list; `versions` — the server
  // refused the version with `-32022` and named its own; `legacy` — anything else.
  async function probe(): Promise<{ kind: 'modern'; result: unknown } | { kind: 'versions'; versions: unknown } | { kind: 'legacy' }> {
    const headers = { 'MCP-Protocol-Version': PROTOCOL_MODERN, 'Mcp-Method': 'server/discover' };
    try {
      const raw = await transport.send({ jsonrpc: '2.0', id: nextId++, method: 'server/discover', params: { _meta: modernMeta(PROTOCOL_MODERN) } }, true, connectTimeoutMs, headers);
      const message = raw as { result?: unknown; error?: { code?: unknown; data?: unknown } } | undefined;
      if (!isRecord(message)) return { kind: 'legacy' };
      if (message.error) {
        if (message.error.code === VERSION_MISMATCH)
          return { kind: 'versions', versions: isRecord(message.error.data) ? message.error.data.supported : undefined };
        return { kind: 'legacy' };
      }
      if (!('result' in message)) return { kind: 'legacy' };
      const result = message.result;
      return isRecord(result) && Array.isArray(result.supportedVersions) ? { kind: 'modern', result } : { kind: 'legacy' };
    } catch (e) {
      // A `-32022` arrives under HTTP 400 as a JSON-RPC error body; the transport hands
      // it back as an McpError with the code and the data.
      if (e instanceof McpError && e.rpc && e.code === VERSION_MISMATCH)
        return { kind: 'versions', versions: isRecord(e.data) ? e.data.supported : undefined };
      return { kind: 'legacy' };
    }
  }

  // The version this client speaks out of what the server named, or the refusal naming
  // what the server offers — a server that names no version at all is refused in its own
  // words (`the server named no version it speaks — …`), never with an empty slot.
  const chosenVersion = (versions: unknown): string => {
    const list = Array.isArray(versions) ? versions : [];
    if (list.includes(PROTOCOL_MODERN)) return PROTOCOL_MODERN;
    const first = list.find((v) => typeof v === 'string' && v);
    throw new McpError(`${first ? `the server speaks ${first}` : 'the server named no version it speaks'} — this host speaks ${PROTOCOL_MODERN}`);
  };

  const settle = (next: Era, nextVersion: string, result: unknown): ConnectInfo => {
    era = next;
    version = nextVersion;
    const reply = readResult(result);
    const info: ConnectInfo = { era: next, protocolVersion: nextVersion, ...reply };
    onEra?.(info);
    return info;
  };

  // The tool list, page by page. On a legacy connection `x-mcp-header` annotations mean
  // nothing: every tool is kept and no `Mcp-Param-*` headers are ever sent. On modern a
  // tool whose annotation breaks the constraints is excluded — it never reaches the
  // model — with one note naming the tool and the reason, and its `inputSchema` feeds
  // the `Mcp-Param-*` headers of its calls.
  async function listTools(): Promise<McpTool[]> {
    const tools: McpTool[] = [];
    const specs = new Map<string, ParamSpec[]>();
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const r = (await request('tools/list', cursor ? { cursor } : {}, connectTimeoutMs)) as { tools?: McpTool[]; nextCursor?: string };
      for (const tool of r?.tools ?? []) {
        if (era !== 'modern') { tools.push(tool); continue; }
        const checked = toolParams(tool.inputSchema);
        if (checked.ok) {
          specs.set(tool.name, checked.params);
          tools.push(tool);
          continue;
        }
        if (!excluded.has(tool.name)) {
          excluded.add(tool.name);
          opts.onNote?.(`tool «${tool.name}» excluded — ${checked.reason}`);
        }
      }
      cursor = r?.nextCursor;
      if (!cursor) break;
    }
    paramSpecs = specs;
    return tools;
  }

  // The skill list a server declaring the skills extension serves, page by page with the
  // same 50-page bound as the tool list. The entries are validated by `skills.ts`.
  async function listSkills(): Promise<unknown[]> {
    const skills: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const r = (await request('skills/list', cursor ? { cursor } : {}, connectTimeoutMs)) as { skills?: unknown[]; nextCursor?: string };
      for (const skill of r?.skills ?? []) skills.push(skill);
      cursor = r?.nextCursor;
      if (!cursor) break;
    }
    return skills;
  }

  // One resource of this connection's server (`resources/read`); a modern request carries
  // the URI as its `Mcp-Name`.
  async function readResource(uri: string): Promise<ResRead> {
    return (await request('resources/read', { uri }, callTimeoutMs)) as ResRead;
  }

  // What a `tools/call` answer is: a task to poll to its end, an `input_required` refusal,
  // or the CallToolResult itself. `resultType` belongs to the modern era; on legacy the
  // answer comes back as it is, whatever fields it carries.
  async function answered(raw: unknown): Promise<McpCallResult> {
    const r = isRecord(raw) ? raw : {};
    if (era === 'modern' && r.resultType === 'input_required') throw new McpError(TOOL_NEEDS_INPUT, { rpc: true });
    if (era === 'modern' && r.resultType === 'task') return pollTask(raw as TaskInfo);
    return (raw ?? {}) as McpCallResult;
  }

  // Polls a task inside the call that started it, until the task ends or the call's own
  // budget (`callTimeoutMs`) runs out. Every wait goes through the injected timers, and
  // no request is given more time than the budget has left: the poll overshoots its
  // deadline by nothing but the last `tasks/cancel` (bounded to 5 s).
  async function pollTask(start: TaskInfo): Promise<McpCallResult> {
    const taskId = (start as { taskId?: unknown }).taskId;
    if (typeof taskId !== 'string' || !taskId) throw new McpError('the task answer named no task id', { rpc: true });
    const deadline = timers.now() + callTimeoutMs;
    let interval = pollInterval(start.pollIntervalMs);
    let waitMs = Math.max(0, Math.min(interval, deadline - timers.now()));
    const wait = (ms: number) => new Promise<void>((resolve) => { timers.set(() => resolve(), ms); });
    // `tasks/cancel` is a mention, not a promise: the answer to the model is the budget
    // or the input_required refusal, never the cancel's own words.
    const cancel = async () => {
      try { await request('tasks/cancel', { taskId }, Math.min(callTimeoutMs, 5_000)); } catch { /* gone */ }
    };
    const overBudget = async (): Promise<never> => {
      await cancel();
      throw new McpError(taskStillWorking(taskId, Math.round(callTimeoutMs / 1000)));
    };
    for (;;) {
      if (waitMs > 0) await wait(waitMs);
      if (timers.now() >= deadline) return overBudget();
      // The check above leaves a positive remainder for the request.
      const answer = (await request('tasks/get', { taskId }, Math.min(callTimeoutMs, deadline - timers.now()))) as TaskInfo | undefined;
      const status = answer?.status;
      if (status === 'completed') return (answer?.result ?? {}) as McpCallResult;
      if (status === 'failed') throw new McpError(taskFailed(answer ?? {}));
      if (status === 'cancelled') throw new McpError(TASK_CANCELLED);
      if (status === 'input_required') {
        await cancel();
        throw new McpError(taskNeedsInput(taskId));
      }
      // `working`, or a status this client does not know: re-read the interval and wait.
      interval = pollInterval(answer?.pollIntervalMs);
      const left = deadline - timers.now();
      if (left <= 0) return overBudget();
      waitMs = Math.min(interval, left);
    }
  }

  return {
    // One probe, one handshake, one answer: which era this connection speaks, the
    // version it settled on, and what the server said about itself.
    async connect(): Promise<ConnectInfo> {
      era = 'legacy';
      version = PROTOCOL_VERSION;
      paramSpecs = new Map();
      excluded.clear();
      const found = await probe();
      if (found.kind === 'modern') return settle('modern', chosenVersion(isRecord(found.result) ? found.result.supportedVersions : undefined), found.result);
      if (found.kind === 'versions') return settle('modern', chosenVersion(found.versions), undefined);
      // Anything else is a legacy server: its own handshake, and its error if it fails.
      const legacy = declaredExtensions(ext, 'legacy');
      const r = await request('initialize', {
        protocolVersion: PROTOCOL_LEGACY,
        capabilities: Object.keys(legacy).length ? { extensions: legacy } : {},
        clientInfo: clientInfo(),
      }, connectTimeoutMs);
      const protocol = isRecord(r) && typeof r.protocolVersion === 'string' ? r.protocolVersion : PROTOCOL_VERSION;
      const info = settle('legacy', protocol, r);
      await notify('notifications/initialized');
      return info;
    },
    get era(): Era {
      return era;
    },
    listTools,
    listSkills,
    readResource,
    // The event types a server offering events lists, page by page with the same
    // 50-page bound as the tool list. The entries are validated by `events.ts`.
    async listEvents(): Promise<unknown[]> {
      const events: unknown[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 50; page++) {
        const r = (await request('events/list', cursor ? { cursor } : {}, connectTimeoutMs)) as { events?: unknown[]; nextCursor?: string };
        for (const event of r?.events ?? []) events.push(event);
        cursor = r?.nextCursor;
        if (!cursor) break;
      }
      return events;
    },
    // One `events/poll` for a subscription: its event name routes the modern request
    // (`Mcp-Name`), and the event's `x-mcp-header` annotations mirror the arguments into
    // `Mcp-Param-*` headers as a tool's call sends them. The caller rebuilds the header
    // plan on a HeaderMismatch.
    async pollEvents(name: string, args: Record<string, unknown>, cursor: string | null, params: readonly ParamSpec[]): Promise<unknown> {
      const headers = era === 'modern' ? paramHeaders(params, args) : {};
      return request('events/poll', { name, arguments: args, cursor }, callTimeoutMs, headers);
    },
    // Whether the server is there, within `connectTimeoutMs`: the legacy era's `ping`,
    // the modern era's `server/discover` (any RPC proves a modern server is there). An
    // answer is a JSON-RPC result or a JSON-RPC error (a server without the method still
    // answered). No answer — what rejects — is: nothing within `connectTimeoutMs`, a
    // connection refused or reset, a stdio process gone, and over HTTP any status that is
    // not 2xx (a 404 there says the session id is no longer known — servers.ts starts a
    // new one on a legacy connection).
    async ping(): Promise<void> {
      try {
        await request(era === 'modern' ? 'server/discover' : 'ping', undefined, connectTimeoutMs);
      } catch (e) {
        if (e instanceof McpError && e.rpc && e.status === undefined) return;
        throw e;
      }
    },
    // A modern call carries the `Mcp-Param-*` headers its tool's last `inputSchema` asks
    // for, beside the method's own headers. A HeaderMismatch says the mirror no longer
    // matches the server's schema: re-read the list once, rebuild the headers and try the
    // call once more; a second mismatch is the error, and no other error is retried. The
    // answer may name a task, which is polled to its end inside this call.
    async callTool(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
      const params = { name, arguments: args };
      const headers = () => (era === 'modern' ? paramHeaders(paramSpecs.get(name) ?? [], args) : {});
      let r: unknown;
      try {
        r = await request('tools/call', params, callTimeoutMs, headers());
      } catch (e) {
        if (era !== 'modern' || !isHeaderMismatch(e)) throw e;
        await listTools();
        r = await request('tools/call', params, callTimeoutMs, headers());
      }
      return answered(r);
    },
    close: () => transport.close(),
  };
}
export type McpClient = ReturnType<typeof createProtocol>;

export function createMcpClient(opts: McpClientOptions) {
  const doFetch: Fetcher = opts.fetch ?? ((u, i) => fetch(u, i));
  let session: string | undefined;
  let protocol = PROTOCOL_VERSION;

  async function post(body: unknown, expectResponse: boolean, timeoutMs: number, headers?: Record<string, string>): Promise<unknown> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    // A request carrying the modern headers is a modern one: it has no session, and its
    // version rides in its own header. A legacy request carries the version header and
    // the session the server handed out, and nothing else.
    const modern = headers !== undefined;
    try {
      const res = await doFetch(opts.url, {
        method: 'POST',
        signal: ctl.signal,
        headers: {
          ...opts.headers,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...(modern ? headers : { 'mcp-protocol-version': protocol, ...(session ? { 'mcp-session-id': session } : {}) }),
        },
        body: JSON.stringify(body),
      });
      // A modern connection has no session: an id a server hands out there is not kept.
      const sid = res.headers.get('mcp-session-id');
      if (sid && !modern) session = sid;
      if (!res.ok) {
        const text = (await res.text().catch(() => '')).slice(0, 2000);
        // A JSON-RPC error body carries the server's own code and data — `-32022`'s
        // version list and `-32020`'s header mismatch come that way, under a 4xx. Any
        // other body is the line's own words.
        const rpc = bodyRpcError(text);
        if (rpc) throw rpcError(rpc, res.status);
        throw new McpError(`HTTP ${res.status}${text.slice(0, 200).replace(/^/, ': ')}`, { status: res.status });
      }
      if (!expectResponse) return undefined;
      const id = (body as { id?: number }).id;
      const type = res.headers.get('content-type') ?? '';
      return type.includes('text/event-stream') ? await fromSse(res, id) : await res.json();
    } catch (e) {
      if (ctl.signal.aborted) throw new McpError(`no answer in ${timeoutMs} ms`, { timeout: true });
      // What fetch itself throws is the line down: nothing reached the server.
      throw e instanceof McpError ? e : new McpError((e as Error).message, { lost: true });
    } finally {
      clearTimeout(timer);
    }
  }

  const protocolClient = createProtocol({ send: post, close: () => {} }, opts, (info) => { protocol = info.protocolVersion; });
  return {
    ...protocolClient,
    get session() { return session; },
    // The connection's era, as `connect()` settled it.
    get era() { return protocolClient.era; },
    // A session the server no longer knows: the next `connect()` starts a new one.
    forgetSession() { session = undefined; },
  };
}

// The JSON-RPC message answering `id` out of an SSE body (`data:` lines, events split by
// a blank line). Other messages the server interleaves — notifications, progress — are
// skipped.
async function fromSse(res: Response, id: number | undefined): Promise<unknown> {
  const text = await res.text();
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
    if (!data) continue;
    try {
      const msg = JSON.parse(data) as { id?: number };
      if (msg && msg.id === id) return msg;
    } catch { /* not JSON — skip */ }
  }
  throw new McpError('the event stream ended without an answer');
}

// A tool result as text for the model: text items as they are, the rest named.
export function resultText(r: McpCallResult): string {
  const parts = (r.content ?? []).map((c) => {
    if (c.type === 'text') return String((c as { text?: unknown }).text ?? '');
    if (c.type === 'image' || c.type === 'audio') return `[${c.type}${(c as { mimeType?: string }).mimeType ? ` ${(c as { mimeType?: string }).mimeType}` : ''} — not shown]`;
    if (c.type === 'resource') {
      const res = (c as { resource?: { uri?: string; text?: string } }).resource;
      return res?.text ?? `[resource ${res?.uri ?? ''}]`;
    }
    if (c.type === 'resource_link') return `[link ${(c as { uri?: string }).uri ?? ''}]`;
    return `[${c.type}]`;
  });
  if (!parts.length && r.structuredContent !== undefined) parts.push(JSON.stringify(r.structuredContent, null, 1));
  return parts.join('\n').trim();
}
