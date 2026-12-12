import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { McpProvider } from '@/modules/providers/shared/mcp/mcp.provider.js';
import type { McpScope, ProviderMcpServer, UpsertProviderMcpServerInput } from '@/shared/types.js';
import {
  AppError,
  readObjectRecord,
  readOptionalString,
  readStringArray,
  readStringRecord,
} from '@/shared/utils.js';

/**
 * The user-level MCP config file agy reads.
 *
 * Measured shape (agy 1.5.25): `~/.gemini/config/mcp_config.json` holding
 * `{ "mcpServers": { "<name>": { command, args, disabled } } }`. Only the USER
 * scope is mounted: agy does not read a project `.agents/mcp_config.json`, so
 * offering a project scope here would be a write that no `agy` process ever
 * picks up — a write-only pretense (task Plan §3).
 */
const AGY_MCP_CONFIG = (homeDir: string): string =>
  path.join(homeDir, '.gemini', 'config', 'mcp_config.json');

const readJsonConfig = async (filePath: string): Promise<Record<string, unknown>> => {
  try {
    const content = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(content) as unknown;
    return readObjectRecord(parsed) ?? {};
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

export class AgyMcpProvider extends McpProvider {
  private readonly homeDir: () => string;

  constructor(homeDir: () => string = os.homedir) {
    super('agy', ['user'], ['stdio']);
    this.homeDir = homeDir;
  }

  protected async readScopedServers(
    scope: McpScope,
    _workspacePath: string,
  ): Promise<Record<string, unknown>> {
    this.assertScope(scope);
    const config = await readJsonConfig(AGY_MCP_CONFIG(this.homeDir()));
    return readObjectRecord(config.mcpServers) ?? {};
  }

  protected async writeScopedServers(
    scope: McpScope,
    _workspacePath: string,
    servers: Record<string, unknown>,
  ): Promise<void> {
    this.assertScope(scope);
    const filePath = AGY_MCP_CONFIG(this.homeDir());
    const config = await readJsonConfig(filePath);
    config.mcpServers = servers;
    await writeJsonConfig(filePath, config);
  }

  protected buildServerConfig(input: UpsertProviderMcpServerInput): Record<string, unknown> {
    if (input.transport !== 'stdio') {
      throw new AppError(`Provider "agy" does not support "${input.transport}" MCP transport.`, {
        code: 'MCP_TRANSPORT_NOT_SUPPORTED',
        statusCode: 400,
      });
    }

    if (!input.command?.trim()) {
      throw new AppError('command is required for stdio MCP servers.', {
        code: 'MCP_COMMAND_REQUIRED',
        statusCode: 400,
      });
    }

    return {
      command: input.command,
      args: input.args ?? [],
      ...(input.env && Object.keys(input.env).length > 0 ? { env: input.env } : {}),
    };
  }

  protected normalizeServerConfig(
    scope: McpScope,
    name: string,
    rawConfig: unknown,
  ): ProviderMcpServer | null {
    const config = readObjectRecord(rawConfig);
    if (!config || typeof config.command !== 'string' || !config.command.trim()) {
      return null;
    }

    return {
      provider: 'agy',
      name,
      scope,
      transport: 'stdio',
      command: config.command,
      args: readStringArray(config.args),
      env: readStringRecord(config.env),
      envVars: readStringArray(config.envVars),
      cwd: readOptionalString(config.cwd),
    };
  }
}
