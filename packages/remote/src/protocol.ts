// The remote plugin protocol, as types. JSON-RPC 2.0, one message per line, both
// directions; the host draws, the plugin describes (a `Frame`); the host's services
// are requests the plugin makes, what changes by itself is a notification the host
// sends. The number is the host API's: a plugin built for one host API speaks that
// host's protocol, and a change a plugin would break on bumps both.
export const PROTOCOL_HOST_API = 4;

// ─── The tree ─────────────────────────────────────────────────────────────────
// The screen vocabulary — a node, the tree it makes, the frame a plugin sends — is
// defined in `@flow-assist/plugin-ui` and re-exported here: one definition for the
// plugin side and the host side alike.
export type { NodeType, Props, Node, Tree, Keycap, ConsumeSpec, Frame } from '@flow-assist/plugin-ui';
export { PLUGIN_UI_V, valuePropFor, compatible } from '@flow-assist/plugin-ui';

// ─── hello ────────────────────────────────────────────────────────────────────
export interface Size { width: number; height: number }
export interface HelloParams {
  hostApi: number;
  flowtty: string;
  size: { terminal: Size; surface: Size };
  config: Record<string, unknown>;
  idleMs: number;
  locale?: string;
}
export interface CommandDecl { name: string; usage?: string; description?: string; minArgs?: number; maxArgs?: number; history?: boolean; values?: Array<string | { value: string; label?: string }> }
export interface ToolDecl { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> }; write?: boolean; maxResultChars?: number; returnsImages?: boolean }
export interface ToolGroupDecl { id: string; tools: ToolDecl[] }
export interface HelloResult {
  hostApi: number | number[];
  name?: string;
  commands?: CommandDecl[];
  keys?: Record<string, string | string[]>;
  entry?: string[];
  tools?: ToolGroupDecl[];
  aiTools?: ToolDecl[];
  configSchema?: Record<string, unknown>; // JSON Schema
  usesCache?: boolean;
}

// ─── Events the host sends ────────────────────────────────────────────────────
// `KeyEvent` and `FieldEvent` re-export with the vocabulary above.
export type { KeyEvent, FieldEvent } from '@flow-assist/plugin-ui';
export interface ResizeEvent { terminal: Size; surface: Size }
export interface VisibleEvent { surface: boolean }
export interface StoreEvent { key: string; value: unknown }

// ─── Requests the host makes ──────────────────────────────────────────────────
export interface ToolRunParams { name: string; args: Record<string, unknown>; call: { id: string } }
export interface ToolRunResult { result: unknown; views?: Array<{ kind: string; data: unknown }> }
export interface CommandRunParams { name: string; arg: string }
export interface StyledSpan { text: string; bold?: boolean; dim?: boolean; underline?: boolean; color?: string; background?: string }
export interface ViewRenderParams { kind: string; data: unknown; width: number }
export interface ViewRenderResult { lines: StyledSpan[][] }

// The method names, so neither side spells one by hand.
export const HOST_REQUESTS = ['hello', 'tool.run', 'command.run', 'view.render', 'shutdown'] as const;
export const HOST_NOTIFICATIONS = ['key', 'changed', 'submitted', 'cancelled', 'toggled', 'resize', 'focus', 'blur', 'visible', 'store', 'cache.flushed', 'afterWrite'] as const;
export const PLUGIN_NOTIFICATIONS = ['frame'] as const;
export const PLUGIN_REQUESTS = ['host.showMessage', 'host.pushLog', 'host.chatLLM', 'host.copyToClipboard', 'host.store.get', 'host.store.set', 'host.cache.get', 'host.cache.set', 'host.cache.del', 'host.config.get'] as const;
