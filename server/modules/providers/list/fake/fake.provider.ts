import type {
  IProvider,
  IProviderAuth,
  IProviderMcp,
  IProviderModels,
  IProviderRuntime,
  IProviderSessionSynchronizer,
  IProviderSessions,
  IProviderShell,
  IProviderSkills,
} from '@/shared/interfaces.js';
import type {
  FetchHistoryOptions,
  FetchHistoryResult,
  LLMProvider,
  McpScope,
  NormalizedMessage,
  ProviderAuthStatus,
  ProviderCurrentActiveModel,
  ProviderModelsDefinition,
  ProviderSkill,
  ProviderSkillCreateInput,
  ProviderSkillListOptions,
  ProviderSkillRemoveInput,
  UpsertProviderMcpServerInput,
} from '@/shared/types.js';
import { AppError } from '@/shared/utils.js';

import {
  FAKE_PREDEFINED_MODELS,
  FAKE_PROVIDER_ID,
  FAKE_TRANSCRIPT_ROWS,
  readFakeTranscriptRow,
} from './fake.fixtures.js';

/**
 * The id as the `IProvider` contract spells it.
 *
 * `IProvider.id` is typed `LLMProvider` and the fixture deliberately is not one
 * (see `fake.fixtures.ts`), so the cast happens exactly once, here. Everything
 * else in this directory reads the string id.
 */
const FAKE_RUNTIME_PROVIDER_ID = FAKE_PROVIDER_ID as LLMProvider;

/**
 * The fake provider: a minimal, read-only adapter that exists so a criterion
 * can add a provider and measure where the edit lands.
 *
 * Every facet answers from a static fixture or an empty list. Nothing here
 * spawns a process, reads a provider home or opens a socket: the point is to
 * exercise the seam (registry row, facets, capability declaration, frontend
 * visibility) without a second identity provider to keep in step. The runtime
 * facet fails closed rather than pretending to run a turn, because a fixture
 * that could accept a dispatch would put a fake provider on a real code path.
 */
export class FakeProvider implements IProvider {
  readonly id: LLMProvider = FAKE_RUNTIME_PROVIDER_ID;

  readonly runtime: IProviderRuntime = {
    run() {
      throw new AppError(
        `Fake provider "${FAKE_PROVIDER_ID}" is a test fixture and mounts no runtime.`,
        { code: 'FAKE_PROVIDER_NO_RUNTIME', statusCode: 400 },
      );
    },
    abort() {
      return false;
    },
  };

  readonly models: IProviderModels = {
    async getSupportedModels(): Promise<ProviderModelsDefinition> {
      return FAKE_PREDEFINED_MODELS;
    },
    async getCurrentActiveModel(): Promise<ProviderCurrentActiveModel> {
      return { model: FAKE_PREDEFINED_MODELS.DEFAULT };
    },
  };

  readonly mcp: IProviderMcp = {
    async listServers(): Promise<Record<McpScope, never[]>> {
      return { user: [], local: [], project: [] };
    },
    async listServersForScope(): Promise<never[]> {
      return [];
    },
    async upsertServer(input: UpsertProviderMcpServerInput): Promise<never> {
      throw new AppError(
        `Fake provider "${FAKE_PROVIDER_ID}" does not persist MCP server "${input.name}".`,
        { code: 'FAKE_PROVIDER_READ_ONLY', statusCode: 400 },
      );
    },
    async removeServer(input: { name: string }): Promise<never> {
      throw new AppError(
        `Fake provider "${FAKE_PROVIDER_ID}" does not persist MCP server "${input.name}".`,
        { code: 'FAKE_PROVIDER_READ_ONLY', statusCode: 400 },
      );
    },
  };

  readonly auth: IProviderAuth = {
    async getStatus(): Promise<ProviderAuthStatus> {
      // A fixture has nothing to install and nothing to authenticate: these are
      // readings, not failures, so the facet resolves rather than throwing.
      return {
        installed: false,
        provider: FAKE_RUNTIME_PROVIDER_ID,
        authenticated: false,
        email: null,
        method: null,
      };
    },
  };

  readonly skills: IProviderSkills = {
    async listSkills(_options?: ProviderSkillListOptions): Promise<ProviderSkill[]> {
      return [];
    },
    async addSkills(_input: ProviderSkillCreateInput): Promise<ProviderSkill[]> {
      return [];
    },
    async removeSkill(input: ProviderSkillRemoveInput) {
      return {
        removed: false,
        provider: FAKE_RUNTIME_PROVIDER_ID,
        directoryName: input.directoryName,
      };
    },
  };

  readonly sessions: IProviderSessions = {
    // No file backs this history: the rows below are the fixture itself, so a
    // stat-based history cache must never treat it as a changing transcript.
    transcriptFileBacked: false,

    normalizeMessage(raw: unknown, sessionId: string | null): NormalizedMessage[] {
      const row = readFakeTranscriptRow(raw);
      if (!row) {
        return [];
      }

      return [
        {
          id: row.id,
          sessionId: sessionId ?? row.id,
          timestamp: row.timestamp,
          provider: FAKE_RUNTIME_PROVIDER_ID,
          kind: 'text',
          role: row.role,
          content: row.text,
        },
      ];
    },

    async fetchHistory(
      sessionId: string,
      options?: FetchHistoryOptions,
    ): Promise<FetchHistoryResult> {
      const all = FAKE_TRANSCRIPT_ROWS.flatMap((row) =>
        this.normalizeMessage(row, sessionId),
      );
      const offset = options?.offset ?? 0;
      const limit = options?.limit ?? null;
      const messages = limit === null ? all.slice(offset) : all.slice(offset, offset + limit);
      const nextIndex = offset + messages.length;

      return {
        messages,
        startIndex: offset,
        total: all.length,
        hasMore: nextIndex < all.length,
        offset,
        limit,
      };
    },
  };

  readonly sessionSynchronizer: IProviderSessionSynchronizer = {
    async synchronize(): Promise<number> {
      // Nothing is indexed: the fixture's sessions are not disk artifacts.
      return 0;
    },
    async synchronizeFile(): Promise<null> {
      return null;
    },
  };

  readonly shell: IProviderShell = {
    displayName: 'Fake',
    launchCommand(options = {}) {
      const resumeSessionId = options.resumeSessionId?.trim();
      if (resumeSessionId) {
        return `fake --resume "${resumeSessionId}"`;
      }
      return options.initialCommand?.trim() || 'fake';
    },
  };
}

/** Builds one fake provider instance; the fixture installer registers it once. */
export function createFakeProvider(): IProvider {
  return new FakeProvider();
}
