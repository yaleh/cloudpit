import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type {
  LLMProvider,
  McpScope,
  McpTransport,
  ProviderMcpServer,
} from '@/shared/types.js';
import {
  readObjectRecord,
  readOptionalString,
  readStringArray,
  readStringRecord,
} from '@/shared/utils.js';

/**
 * Shared MCP config primitives.
 *
 * Provider adapters differ in WHERE a server declaration lives and WHICH
 * transports they accept; they do not differ in how a declaration file is read
 * or how one native entry is normalized onto the app's `ProviderMcpServer`
 * vocabulary. Those two behaviours live here once, so an adapter keeps only its
 * file paths, its scope list and its transport descriptor.
 */

/**
 * Reads one JSON config object, treating an absent file as empty.
 *
 * Every provider store is optional: a user who never configured MCP has no
 * file at all, which is the same state as a file holding `{}`. A present but
 * unreadable or malformed file still throws — silently swallowing it would let
 * an upsert overwrite a config this app failed to parse.
 */
export const readJsonConfig = async (filePath: string): Promise<Record<string, unknown>> => {
  try {
    const content = await readFile(filePath, 'utf8');
    return readObjectRecord(JSON.parse(content)) ?? {};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {};
    }
    throw error;
  }
};

/** Writes one config object, creating its parent directory first. */
export const writeJsonConfig = async (
  filePath: string,
  data: Record<string, unknown>,
): Promise<void> => {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
};

/**
 * The transport a native entry declares, or null when it names none this
 * provider supports.
 *
 * `declaredTransports` is the provider's descriptor: CodeBuddy accepts `sse`,
 * DSH does not. A `type` the provider does not support falls through to the
 * shape heuristics (`command` ⇒ stdio, `url` ⇒ http), exactly as it did when
 * each adapter carried its own copy.
 */
export const readMcpTransport = (
  config: Record<string, unknown>,
  declaredTransports: readonly McpTransport[],
): McpTransport | null => {
  const declared = readOptionalString(config.type);
  if (declared && (declaredTransports as readonly string[]).includes(declared)) {
    return declared as McpTransport;
  }
  if (readOptionalString(config.command)) {
    return 'stdio';
  }
  if (readOptionalString(config.url)) {
    return 'http';
  }
  return null;
};

/**
 * Normalizes one native MCP entry onto the app's provider-neutral shape.
 *
 * Returns null when the entry is not an object or names no usable transport —
 * the caller lists only entries the app can actually represent. `provider` is
 * the caller's own identity; everything else is derived from the entry.
 */
export const normalizeMcpServerConfig = (
  provider: LLMProvider,
  scope: McpScope,
  name: string,
  rawConfig: unknown,
  declaredTransports: readonly McpTransport[],
): ProviderMcpServer | null => {
  const config = readObjectRecord(rawConfig);
  if (!config) {
    return null;
  }
  const transport = readMcpTransport(config, declaredTransports);
  if (!transport) {
    return null;
  }

  return {
    provider,
    name,
    scope,
    transport,
    command: readOptionalString(config.command),
    args: readStringArray(config.args),
    env: readStringRecord(config.env),
    envVars: readStringArray(config.envVars),
    cwd: readOptionalString(config.cwd),
    url: readOptionalString(config.url),
    headers: readStringRecord(config.headers),
  };
};
