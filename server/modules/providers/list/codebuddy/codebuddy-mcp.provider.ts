import os from 'node:os';
import path from 'node:path';

import {
  normalizeMcpServerConfig,
  readJsonConfig,
  writeJsonConfig,
} from '@/modules/providers/shared/mcp-config-normalization.js';
import { McpProvider } from '@/modules/providers/shared/mcp/mcp.provider.js';
import type { McpScope, ProviderMcpServer, UpsertProviderMcpServerInput } from '@/shared/types.js';
import { readObjectRecord } from '@/shared/utils.js';

/**
 * The MCP config files CodeBuddy reads (measured, proposal §5).
 *
 * - user: `$HOME/.codebuddy/.mcp.json` holding
 *   `{"mcpServers": { "<name>": { … } }, "disabledMcpServers": []}`.
 * - project: `<workspace>/.mcp.json`, the same two keys, scoped to the project.
 * - local: `$HOME/.codebuddy.json` under
 *   `projects.<absolute cwd>.mcpServers` (with a per-project
 *   `disabledMcpServers` array beside it).
 *
 * Every entry the CLI writes carries a non-standard `"print": true` flag, so
 * this adapter writes it too rather than dropping a key the CLI set. The
 * CLI's own writer uses a property-level update (`mcpServers` only), so other
 * keys in each file — project history, another project's entry, or
 * `disabledMcpServers` — must survive an upsert/remove untouched.
 */
const CODEBUDDY_USER_MCP_CONFIG = (homeDir: string): string =>
  path.join(homeDir, '.codebuddy', '.mcp.json');

const CODEBUDDY_LOCAL_CONFIG = (homeDir: string): string =>
  path.join(homeDir, '.codebuddy.json');

const CODEBUDDY_PROJECT_MCP_CONFIG = (workspacePath: string): string =>
  path.join(workspacePath, '.mcp.json');

export class CodebuddyMcpProvider extends McpProvider {
  private readonly homeDir: () => string;

  constructor(homeDir: () => string = os.homedir) {
    super('codebuddy', ['user', 'project', 'local'], ['stdio', 'http', 'sse']);
    this.homeDir = homeDir;
  }

  protected async readScopedServers(
    scope: McpScope,
    workspacePath: string,
  ): Promise<Record<string, unknown>> {
    this.assertScope(scope);

    if (scope === 'project') {
      const config = await readJsonConfig(CODEBUDDY_PROJECT_MCP_CONFIG(workspacePath));
      return readObjectRecord(config.mcpServers) ?? {};
    }

    if (scope === 'local') {
      const config = await readJsonConfig(CODEBUDDY_LOCAL_CONFIG(this.homeDir()));
      const projects = readObjectRecord(config.projects);
      const projectEntry = readObjectRecord(projects?.[path.resolve(workspacePath)]);
      return readObjectRecord(projectEntry?.mcpServers) ?? {};
    }

    const config = await readJsonConfig(CODEBUDDY_USER_MCP_CONFIG(this.homeDir()));
    return readObjectRecord(config.mcpServers) ?? {};
  }

  protected async writeScopedServers(
    scope: McpScope,
    workspacePath: string,
    servers: Record<string, unknown>,
  ): Promise<void> {
    this.assertScope(scope);

    if (scope === 'project') {
      const filePath = CODEBUDDY_PROJECT_MCP_CONFIG(workspacePath);
      const config = await readJsonConfig(filePath);
      config.mcpServers = servers;
      await writeJsonConfig(filePath, config);
      return;
    }

    if (scope === 'local') {
      const filePath = CODEBUDDY_LOCAL_CONFIG(this.homeDir());
      const config = await readJsonConfig(filePath);
      const projects = readObjectRecord(config.projects) ?? {};
      const projectKey = path.resolve(workspacePath);
      const projectEntry = readObjectRecord(projects[projectKey]) ?? {};
      projectEntry.mcpServers = servers;
      projects[projectKey] = projectEntry;
      config.projects = projects;
      await writeJsonConfig(filePath, config);
      return;
    }

    const filePath = CODEBUDDY_USER_MCP_CONFIG(this.homeDir());
    const config = await readJsonConfig(filePath);
    config.mcpServers = servers;
    await writeJsonConfig(filePath, config);
  }

  protected buildServerConfig(input: UpsertProviderMcpServerInput): Record<string, unknown> {
    // The CLI writes `print:true` on every entry it creates; keep it so a
    // round-trip through this app looks the same to the CLI.
    const base: Record<string, unknown> = { type: input.transport, print: true };

    if (input.transport === 'stdio') {
      if (!input.command?.trim()) {
        throw new Error('command is required for stdio MCP servers.');
      }
      base.command = input.command;
      base.args = input.args ?? [];
      if (input.env && Object.keys(input.env).length > 0) {
        base.env = input.env;
      }
      return base;
    }

    if (!input.url?.trim()) {
      throw new Error('url is required for http/sse MCP servers.');
    }
    base.url = input.url;
    if (input.headers && Object.keys(input.headers).length > 0) {
      base.headers = input.headers;
    }
    return base;
  }

  protected normalizeServerConfig(
    scope: McpScope,
    name: string,
    rawConfig: unknown,
  ): ProviderMcpServer | null {
    return normalizeMcpServerConfig('codebuddy', scope, name, rawConfig, this.supportedTransports);
  }
}
