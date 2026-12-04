/**
 * Wire encoding between the browser renderer and the member's Alran host instance.
 *
 * Electron IPC uses the structured-clone algorithm; JSON alone would silently turn binary data,
 * dates, maps, sets and `undefined` array slots into something else. Values that JSON cannot
 * carry are tagged as `{ "$alran": <tag>, "v": ... }`. A plain object that itself has an
 * `$alran` key is escaped the same way, so decoding never misreads user data.
 *
 * Shared by the browser (`electronBridge.ts`) and the host (`web-host/`); keep it free of DOM and
 * Node APIs.
 */

const TAG = '$alran';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function encode(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === undefined) return { [TAG]: 'undef' };
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (Number.isFinite(value)) return value;
    return { [TAG]: 'num', v: String(value) };
  }
  if (typeof value === 'bigint') return { [TAG]: 'bigint', v: value.toString() };
  if (typeof value === 'function' || typeof value === 'symbol') {
    throw new TypeError(`An object could not be cloned: ${typeof value} values cannot cross the Alran host bridge`);
  }
  if (value instanceof Date) return { [TAG]: 'date', v: value.toISOString() };
  if (value instanceof ArrayBuffer) return { [TAG]: 'ab', v: toBase64(new Uint8Array(value)) };
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    // Node Buffers arrive in the browser as Uint8Array, as they do over Electron IPC.
    const kind = value.constructor?.name === 'Buffer' ? 'Uint8Array' : value.constructor?.name ?? 'Uint8Array';
    return { [TAG]: 'bytes', k: kind, v: toBase64(bytes) };
  }
  if (typeof value !== 'object') return value;
  if (seen.has(value)) throw new TypeError('An object could not be cloned: circular structure');
  seen.add(value);
  try {
    if (value instanceof Error) return { [TAG]: 'error', name: value.name, message: value.message, stack: value.stack ?? null };
    if (value instanceof Map) return { [TAG]: 'map', v: [...value].map(([k, v]) => [encode(k, seen), encode(v, seen)]) };
    if (value instanceof Set) return { [TAG]: 'set', v: [...value].map((v) => encode(v, seen)) };
    if (Array.isArray(value)) return value.map((entry) => encode(entry, seen));
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry === 'function' || typeof entry === 'symbol') continue; // structured clone drops neither, IPC callers never send them
      out[key] = encode(entry, seen);
    }
    return TAG in out ? { [TAG]: 'obj', v: out } : out;
  } finally {
    seen.delete(value);
  }
}

const TYPED: Record<string, (bytes: Uint8Array) => unknown> = {
  Uint8Array: (b) => b,
  Int8Array: (b) => new Int8Array(b.buffer),
  Uint8ClampedArray: (b) => new Uint8ClampedArray(b.buffer),
  Int16Array: (b) => new Int16Array(b.buffer),
  Uint16Array: (b) => new Uint16Array(b.buffer),
  Int32Array: (b) => new Int32Array(b.buffer),
  Uint32Array: (b) => new Uint32Array(b.buffer),
  Float32Array: (b) => new Float32Array(b.buffer),
  Float64Array: (b) => new Float64Array(b.buffer),
  DataView: (b) => new DataView(b.buffer),
};

export function decode(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(decode);
  const record = value as Record<string, unknown>;
  const tag = record[TAG];
  if (typeof tag === 'string') {
    switch (tag) {
      case 'undef': return undefined;
      case 'num': return Number(record.v);
      case 'bigint': return BigInt(record.v as string);
      case 'date': return new Date(record.v as string);
      case 'ab': return fromBase64(record.v as string).buffer;
      case 'bytes': return (TYPED[record.k as string] ?? TYPED.Uint8Array)(fromBase64(record.v as string));
      case 'error': {
        const error = new Error(record.message as string);
        error.name = record.name as string;
        if (record.stack) error.stack = record.stack as string;
        return error;
      }
      case 'map': return new Map((record.v as [unknown, unknown][]).map(([k, v]) => [decode(k), decode(v)]));
      case 'set': return new Set((record.v as unknown[]).map(decode));
      case 'obj': return decodeObject(record.v as Record<string, unknown>);
      default: throw new TypeError(`Unknown Alran wire tag: ${tag}`);
    }
  }
  return decodeObject(record);
}

function decodeObject(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) out[key] = decode(entry);
  return out;
}

/** Browser -> host frames. */
export type ClientFrame =
  | { t: 'invoke'; id: number; channel: string; args: unknown[] }
  | { t: 'send'; channel: string; args: unknown[] }
  /** The renderer finished starting (the page "loaded"). */
  | { t: 'loaded' }
  /** Tab state the main process asks Electron for: focus, size, colour scheme, user activity. */
  | { t: 'env'; focused?: boolean; width?: number; height?: number; prefersDark?: boolean; active?: boolean }
  | { t: 'command-result'; id: number; ok: boolean; value?: unknown; error?: string };

/** Host -> browser frames. */
export type HostFrame =
  | { t: 'result'; id: number; ok: true; value: unknown }
  | { t: 'result'; id: number; ok: false; error: { name: string; message: string } }
  | { t: 'event'; channel: string; args: unknown[] }
  | { t: 'hello'; instance: string; boot: BootSnapshot }
  /** Something only the browser can do for the main process (open a URL, notify, set the title). */
  | { t: 'command'; id: number; name: string; payload: unknown };

/** Query parameters the tab sends with the WebSocket upgrade. */
export interface TabHello {
  /** The window this tab rendered before a reload (sessionStorage), so it gets the same one back. */
  window?: string;
  prefersDark: boolean;
  width: number;
  height: number;
  dpr: number;
  locale: string;
}

/** What the renderer needs before it starts, read from the real main process by the host. */
export interface BootSnapshot {
  /** Values of the preload's synchronous channels, computed by their real `ipcMain.on` handlers. */
  sync: Record<string, unknown>;
  /** Browser-build capability flags (desktop-only features are off). */
  capabilities: Record<string, boolean>;
  user: { subjectId: string; companyId: string; displayName: string | null };
  window: { id: number; url: string };
}
