/**
 * The pure device-authorization contract
 * (gap-shared-instance-mcp-device-flow).
 *
 * Everything here is I/O-free: code shapes, the exact origin/session validators,
 * the read-only-default request/frame policy normalizers, hash-only code helpers
 * and the result types the flow and its routes exchange. Keeping it a leaf (it
 * imports only `node:crypto` and the error type) lets the flow stay a small
 * service and lets the criterion exercise the validators without a database.
 */
import { createHash, randomBytes } from 'node:crypto';

import { AppError } from '@/shared/utils.js';

import type { Role } from './contract.js';

/** A request lives at most ten minutes — inside the fifteen-minute ceiling. */
export const DEVICE_REQUEST_TTL_MS = 10 * 60 * 1000;
/** Minimum poll interval; `slow_down` grows it by five seconds up to the maximum. */
export const DEVICE_POLL_INTERVAL_MS = 5_000;
export const DEVICE_POLL_INTERVAL_MAX_MS = 60_000;
/** The user code is short by design; eight unambiguous symbols are 40 bits. */
export const DEVICE_USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const DEVICE_USER_CODE_LENGTH = 8;
/** The exact methods the read-only default lets through without a per-run opt-in. */
export const DEVICE_SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'] as const;
const SAFE_METHODS = new Set<string>(DEVICE_SAFE_METHODS);
const MAX_MUTATIONS = 8;
const MAX_FRAMES = 8;
const REQUEST_PATH = /^(GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE) (\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)$/;
const FRAME_TYPE = /^[a-z][a-z0-9._-]{0,63}$/;
const READ_FRAMES = new Set(['chat.subscribe', 'activity.subscribe']);

/** A stable refusal the route envelope forwards; the code is the client contract. */
export function deviceError(code: string, statusCode: number, message: string): AppError {
  return new AppError(message, { code, statusCode });
}

/** Only a digest of a device code / user code ever reaches storage. */
export function hashDeviceSecret(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * An exact `https://host[:port]` with no credentials, path, query or fragment. The
 * server never infers the target from a ticket/page; the user sees this literal.
 */
export function normalizeDeviceOrigin(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length === 0) throw deviceError('SHARED_INSTANCE_DEVICE_ORIGIN_INVALID', 400, 'origin must be a non-empty string');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw deviceError('SHARED_INSTANCE_DEVICE_ORIGIN_INVALID', 400, 'origin is not a URL');
  }
  if (url.protocol !== 'https:') throw deviceError('SHARED_INSTANCE_DEVICE_ORIGIN_INVALID', 400, 'origin must use https');
  if (url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw deviceError('SHARED_INSTANCE_DEVICE_ORIGIN_INVALID', 400, 'origin must be a bare origin');
  }
  return url.origin;
}

/** The exact `/session/<id>` path; no query, fragment or extra segment. */
export function normalizeDeviceSessionPath(raw: unknown): string {
  if (typeof raw !== 'string' || !/^\/session\/[A-Za-z0-9_-]+$/.test(raw)) {
    throw deviceError('SHARED_INSTANCE_DEVICE_PATH_INVALID', 400, 'sessionPath must be /session/<id>');
  }
  return raw;
}

/** Uppercases and strips dashes/spaces, then checks the alphabet and length. */
export function normalizeDeviceUserCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.toUpperCase().replace(/[\s-]/g, '');
  if (value.length !== DEVICE_USER_CODE_LENGTH) return null;
  for (const character of value) if (!DEVICE_USER_CODE_ALPHABET.includes(character)) return null;
  return value;
}

/** A declared opt-in is an exact non-safe `METHOD /path`; safe methods need none. */
export function normalizeDeviceMutations(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_MUTATIONS) {
    throw deviceError('SHARED_INSTANCE_DEVICE_POLICY_INVALID', 400, 'requestedMutations must be an array of at most eight entries');
  }
  return raw.map((entry) => {
    const match = typeof entry === 'string' ? REQUEST_PATH.exec(entry) : null;
    if (match === null || SAFE_METHODS.has(match[1])) {
      throw deviceError('SHARED_INSTANCE_DEVICE_POLICY_INVALID', 400, 'each entry must be a non-safe "METHOD /path"');
    }
    return `${match[1]} ${match[2]}`;
  });
}

/** A declared frame opt-in is an exact mutating frame type; read frames need none. */
export function normalizeDeviceFrames(raw: unknown): string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_FRAMES) {
    throw deviceError('SHARED_INSTANCE_DEVICE_POLICY_INVALID', 400, 'requestedFrames must be an array of at most eight entries');
  }
  return raw.map((entry) => {
    if (typeof entry !== 'string' || !FRAME_TYPE.test(entry) || READ_FRAMES.has(entry)) {
      throw deviceError('SHARED_INSTANCE_DEVICE_POLICY_INVALID', 400, 'each frame must be a mutating frame type');
    }
    return entry;
  });
}

/** Reads a JSON string list from a row column; a corrupt value reads as no opt-ins. */
export function parseDeviceList(value: string): string[] {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

/** A fresh 8-symbol user code and its dashed display form. */
export function generateDeviceUserCode(): string {
  const bytes = randomBytes(DEVICE_USER_CODE_LENGTH);
  let code = '';
  for (const byte of bytes) code += DEVICE_USER_CODE_ALPHABET[byte % DEVICE_USER_CODE_ALPHABET.length];
  return code;
}

export function formatDeviceUserCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** The public view the authorization page renders; no device/user code is echoed. */
export type DeviceRequestView = {
  readonly status: 'pending' | 'approved' | 'denied';
  readonly origin: string;
  readonly sessionPath: string;
  readonly requestedMutations: readonly string[];
  readonly requestedFrames: readonly string[];
  readonly readOnlyDefault: true;
  readonly role: Role;
  /**
   * The two lifetimes an approval may grant, in seconds, so the page renders the
   * server's policy instead of duplicating constants. `standardSeconds` is the
   * default; `rememberedSeconds` applies only when the user ticks the explicit
   * remember control.
   */
  readonly sessionLifetimes: {
    readonly standardSeconds: number;
    readonly rememberedSeconds: number;
  };
  /** True once an approval has recorded the explicit remember consent. */
  readonly remembered: boolean;
  readonly expiresAt: number;
  readonly expiresIn: number;
};

/** What one runner poll learns. `approved` carries the one-time handoff ticket. */
export type DevicePollResult =
  | { readonly status: 'pending' | 'slow_down'; readonly intervalMs: number }
  | { readonly status: 'access_denied' | 'expired_token' | 'invalid_grant' }
  | { readonly status: 'approved'; readonly ticket: string; readonly role: string; readonly expiresAt: number };
