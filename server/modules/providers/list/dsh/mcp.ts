import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { McpProvider } from '@/modules/providers/shared/mcp/mcp.provider.js';
import type { McpScope, McpTransport, ProviderMcpServer, UpsertProviderMcpServerInput } from '@/shared/types.js';
import {
  AppError,
  readObjectRecord,
  readOptionalString,
  readStringArray,
  readStringRecord,
} from '@/shared/utils.js';

/**
 * DSH's user-scope MCP store.
 *
 * The measured DSH contract (M0 proposal §2–§3) receives MCP servers ONLY as
 * `session/new` / `session/resume` params: `initialize` advertises
 * `mcpCapabilities: { http: true }`, and `@deepseek-ai/dsh-acp`'s `mcp.ts`
 * accepts exactly the stable stdio and Streamable-HTTP declarations, rejecting
 * every other transport. There is no DSH-native user config file in the
 * measured contract.
 *
 * This app is the ACP client, so the user-scope declaration it will hand to
 * `session/new` (M2) has to persist somewhere. It lives in the cross-agent
 * directory convention beside the skills DSH reads: `~/.agents/mcp_config.json`,
 * same `{ "mcpServers": { ... } }` shape agy's reader uses. It is an APP-OWNED
 * store, not a file DSH reads on its own; M2 converts an entry into the ACP
 * declaration. Only the USER scope is mounted — there is no project/local
 * DSH config to write, so offering one would be a write-only pretense.
 *
 * Transports are exactly the two ACP accepts: `stdio` and `http`. An `sse`
 * entry would be stored somewhere DSH refuses at `session/new`, so it is
 * rejected here with the ACP layer's own vocabulary.
 */
export const resolveDshMcpConfigPath = (homeDir: string): string =>
  path.join(homeDir, '.agents', 'mcp_config.json');

const readJsonConfig = async (filePath: string): Promise<Record<string, unknown>> => {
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

const writeJsonConfig = async (filePath: string, data: Record<string, unknown>): Promise<void> => {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
};

const readTransport = (config: Record<string, unknown>): McpTransport | null => {
  const declared = readOptionalString(config.type);
  if (declared === 'stdio' || declared === 'http') {
    return declared;
  }
  if (readOptionalString(config.command)) {
    return 'stdio';
  }
  if (readOptionalString(config.url)) {
    return 'http';
  }
  return null;
};

export class DshMcpProvider extends McpProvider {
  private readonly homeDir: () => string;

  constructor(homeDir: () => string = os.homedir) {
    super('dsh', ['user'], ['stdio', 'http']);
    this.homeDir = homeDir;
  }

  protected async readScopedServers(
    scope: McpScope,
    _workspacePath: string,
  ): Promise<Record<string, unknown>> {
    this.assertScope(scope);
    const config = await readJsonConfig(resolveDshMcpConfigPath(this.homeDir()));
    return readObjectRecord(config.mcpServers) ?? {};
  }

  protected async writeScopedServers(
    scope: McpScope,
    _workspacePath: string,
    servers: Record<string, unknown>,
  ): Promise<void> {
    this.assertScope(scope);
    const filePath = resolveDshMcpConfigPath(this.homeDir());
    const config = await readJsonConfig(filePath);
    config.mcpServers = servers;
    await writeJsonConfig(filePath, config);
  }

  protected buildServerConfig(input: UpsertProviderMcpServerInput): Record<string, unknown> {
    if (input.transport === 'stdio') {
      if (!input.command?.trim()) {
        throw new AppError('command is required for stdio MCP servers.', {
          code: 'MCP_SERVER_COMMAND_REQUIRED',
          statusCode: 400,
        });
      }
      // ACP stdio declarations carry no discriminant: `command` IS the shape.
      const config: Record<string, unknown> = { command: input.command, args: input.args ?? [] };
      if (input.env && Object.keys(input.env).length > 0) {
        config.env = input.env;
      }
      return config;
    }

    if (!input.url?.trim()) {
      throw new AppError('url is required for http MCP servers.', {
        code: 'MCP_SERVER_URL_REQUIRED',
        statusCode: 400,
      });
    }
    const config: Record<string, unknown> = { type: 'http', url: input.url };
    if (input.headers && Object.keys(input.headers).length > 0) {
      config.headers = input.headers;
    }
    return config;
  }

  protected normalizeServerConfig(
    scope: McpScope,
    name: string,
    rawConfig: unknown,
  ): ProviderMcpServer | null {
    const config = readObjectRecord(rawConfig);
    if (!config) {
      return null;
    }
    const transport = readTransport(config);
    if (!transport) {
      return null;
    }

    return {
      provider: 'dsh',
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
  }
}
