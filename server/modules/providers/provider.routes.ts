import express, { type Request, type Response } from 'express';

import { sessionProfileBindingDb, sessionsDb } from '@/modules/database/index.js';
import { providerAuthService } from '@/modules/providers/services/provider-auth.service.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';
import { providerCommandsService } from '@/modules/providers/services/provider-commands.service.js';
import { providerMcpService } from '@/modules/providers/services/mcp.service.js';
import { providerModelsService } from '@/modules/providers/services/provider-models.service.js';
import { providerApprovalsService } from '@/modules/providers/services/provider-approvals.service.js';
import { providerTokenUsageService } from '@/modules/providers/services/provider-token-usage.service.js';
import { providerSkillsService } from '@/modules/providers/services/skills.service.js';
import { bindProviderLaunchMetadata } from '@/modules/providers/services/resident-launch-options.service.js';
import { sessionConversationsSearchService } from '@/modules/providers/services/sessions/index.js';
import { sessionsService } from '@/modules/providers/services/sessions/index.js';
import { discussionDetails, discussionSessionFor, readDiscussionMessages, readDiscussionOutline } from '@/modules/providers/services/discussion-session-read.service.js';
import { uiLastOpenedSessionService } from '@/modules/providers/services/sessions/ui-last-opened-session.service.js';
import type {
  CustomProviderModelEffort,
  CustomProviderModelInput,
  HostMode,
  ProviderModelConfig,
  ProviderModelEnvRow,
  LLMProvider,
  McpScope,
  McpTransport,
  ProviderSkillCreateFile,
  ProviderSkillCreateInput,
  SessionLaunchSelection,
  UpsertProviderMcpServerInput,
} from '@/shared/types.js';
import { AppError, asyncHandler, createApiSuccessResponse, readOptionalString } from '@/shared/utils.js';

import { prepareSessionLaunchSelection, recordSessionModelSelection } from './agy/agy-session-profile-binding.js';
import { registerAgyProfileSessionRoutes } from './agy/agy-profile-session-routes.js';
import { agyModelRepairService } from './services/agy-model-repair.service.js';

const router = express.Router();

const readPathParam = (value: unknown, name: string): string => {
  if (typeof value === 'string') {
    return value;
  }

  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0];
  }

  throw new AppError(`${name} path parameter is invalid.`, {
    code: 'INVALID_PATH_PARAMETER',
    statusCode: 400,
  });
};

const normalizeProviderParam = (value: unknown): string =>
  readPathParam(value, 'provider').trim().toLowerCase();

const SESSION_ID_PATTERN = /^[a-zA-Z0-9._-]{1,120}$/;

const parseSessionId = (value: unknown): string => {
  const sessionId = readPathParam(value, 'sessionId').trim();
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw new AppError('Invalid sessionId.', {
      code: 'INVALID_SESSION_ID',
      statusCode: 400,
    });
  }

  return sessionId;
};

function authenticatedUserId(req: Request): number | null {
  const id = (req as Request & { user?: { id?: unknown } }).user?.id;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null;
}

function assertDshSessionOwner(req: Request, sessionId: string): void {
  const session = sessionsDb.getSessionById(sessionId);
  if (!session || session.provider !== 'dsh') return;
  if (authenticatedUserId(req) === null || session.user_id !== authenticatedUserId(req)) {
    throw new AppError('Session not found.', { code: 'SESSION_NOT_FOUND', statusCode: 404 });
  }
}

const parseOptionalBooleanQuery = (value: unknown, name: string): boolean | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const normalized = readOptionalString(value);
  if (!normalized) {
    return undefined;
  }

  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }

  throw new AppError(`${name} must be "true" or "false".`, {
    code: 'INVALID_QUERY_PARAMETER',
    statusCode: 400,
  });
};

const parseMcpScope = (value: unknown): McpScope | undefined => {
  if (value === undefined) {
    return undefined;
  }

  const normalized = readOptionalString(value);
  if (!normalized) {
    return undefined;
  }

  if (normalized === 'user' || normalized === 'local' || normalized === 'project') {
    return normalized;
  }

  throw new AppError(`Unsupported MCP scope "${normalized}".`, {
    code: 'INVALID_MCP_SCOPE',
    statusCode: 400,
  });
};

const parseMcpTransport = (value: unknown): McpTransport => {
  const normalized = readOptionalString(value);
  if (!normalized) {
    throw new AppError('transport is required.', {
      code: 'MCP_TRANSPORT_REQUIRED',
      statusCode: 400,
    });
  }

  if (normalized === 'stdio' || normalized === 'http' || normalized === 'sse') {
    return normalized;
  }

  throw new AppError(`Unsupported MCP transport "${normalized}".`, {
    code: 'INVALID_MCP_TRANSPORT',
    statusCode: 400,
  });
};

const parseMcpUpsertPayload = (payload: unknown): UpsertProviderMcpServerInput => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const name = readOptionalString(body.name);
  if (!name) {
    throw new AppError('name is required.', {
      code: 'MCP_NAME_REQUIRED',
      statusCode: 400,
    });
  }

  const transport = parseMcpTransport(body.transport);
  const scope = parseMcpScope(body.scope);
  const workspacePath = readOptionalString(body.workspacePath);

  return {
    name,
    transport,
    scope,
    workspacePath,
    command: readOptionalString(body.command),
    args: Array.isArray(body.args) ? body.args.filter((entry): entry is string => typeof entry === 'string') : undefined,
    env: typeof body.env === 'object' && body.env !== null
      ? Object.fromEntries(
        Object.entries(body.env as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
      : undefined,
    cwd: readOptionalString(body.cwd),
    url: readOptionalString(body.url),
    headers: typeof body.headers === 'object' && body.headers !== null
      ? Object.fromEntries(
        Object.entries(body.headers as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
      : undefined,
    envVars: Array.isArray(body.envVars)
      ? body.envVars.filter((entry): entry is string => typeof entry === 'string')
      : undefined,
    bearerTokenEnvVar: readOptionalString(body.bearerTokenEnvVar),
    envHttpHeaders: typeof body.envHttpHeaders === 'object' && body.envHttpHeaders !== null
      ? Object.fromEntries(
        Object.entries(body.envHttpHeaders as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
      : undefined,
  };
};

const parseProviderSkillCreatePayload = (payload: unknown): ProviderSkillCreateInput => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const rawEntries = Array.isArray(body.entries)
    ? body.entries
    : typeof body.content === 'string'
      ? [{
          content: body.content,
          directoryName: body.directoryName,
          fileName: body.fileName,
          files: body.files,
        }]
      : null;

  if (!rawEntries || rawEntries.length === 0) {
    throw new AppError('At least one skill entry is required.', {
      code: 'PROVIDER_SKILLS_REQUIRED',
      statusCode: 400,
    });
  }

  const entries = rawEntries.map((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      throw new AppError(`Skill entry ${index + 1} must be an object.`, {
        code: 'INVALID_REQUEST_BODY',
        statusCode: 400,
      });
    }

    const record = entry as Record<string, unknown>;
    const content = typeof record.content === 'string' ? record.content : '';
    const directoryName = readOptionalString(record.directoryName);
    const fileName = readOptionalString(record.fileName);
    const rawFiles = record.files;

    if (!content.trim()) {
      throw new AppError(`Skill entry ${index + 1} must include markdown content.`, {
        code: 'PROVIDER_SKILL_CONTENT_REQUIRED',
        statusCode: 400,
      });
    }

    if (rawFiles !== undefined && !Array.isArray(rawFiles)) {
      throw new AppError(`Skill entry ${index + 1} files must be an array.`, {
        code: 'INVALID_REQUEST_BODY',
        statusCode: 400,
      });
    }

    const files: ProviderSkillCreateFile[] | undefined = rawFiles?.map((file, fileIndex) => {
      if (!file || typeof file !== 'object') {
        throw new AppError(`Skill entry ${index + 1} file ${fileIndex + 1} must be an object.`, {
          code: 'INVALID_REQUEST_BODY',
          statusCode: 400,
        });
      }

      const fileRecord = file as Record<string, unknown>;
      const relativePath = readOptionalString(fileRecord.relativePath);
      const fileContent = typeof fileRecord.content === 'string' ? fileRecord.content : null;
      const encoding = fileRecord.encoding === 'utf8' || fileRecord.encoding === 'base64'
        ? fileRecord.encoding
        : null;

      if (!relativePath || fileContent === null || !encoding) {
        throw new AppError(
          `Skill entry ${index + 1} file ${fileIndex + 1} requires relativePath, content, and encoding.`,
          {
            code: 'INVALID_REQUEST_BODY',
            statusCode: 400,
          },
        );
      }

      return {
        relativePath,
        content: fileContent,
        encoding,
      };
    });

    return {
      content,
      directoryName,
      fileName,
      files,
    };
  });

  return { entries };
};

const parseProvider = (value: unknown): LLMProvider => {
  const normalized = normalizeProviderParam(value);
  // Derive the id space from the union-keyed capability matrix. A new provider is
  // accepted here the moment its (compile-enforced) matrix row exists, so this file
  // keeps no second hard-coded provider list; a runtime id registered outside the
  // union (the debug agent) has no matrix row and stays rejected by these routes.
  const known = providerCapabilitiesService
    .listAllProviderCapabilities()
    .some((capabilities) => capabilities.provider === normalized);
  if (known) return normalized as LLMProvider;

  throw new AppError(`Unsupported provider "${normalized}".`, {
    code: 'UNSUPPORTED_PROVIDER',
    statusCode: 400,
  });
};

/** Both fields are optional: an empty body forks the whole conversation. */
const parseSessionForkPayload = (payload: unknown): { upToAnchorId?: string; title?: string } => {
  if (payload === undefined || payload === null) {
    return {};
  }
  if (typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const upToAnchorId = typeof body.upToAnchorId === 'string' ? body.upToAnchorId.trim() : '';
  const title = typeof body.title === 'string' ? body.title.trim() : '';

  return {
    ...(upToAnchorId ? { upToAnchorId } : {}),
    ...(title ? { title } : {}),
  };
};

const parseSessionRenameSummary = (payload: unknown): string => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const summary = typeof body.summary === 'string' ? body.summary.trim() : '';
  if (!summary) {
    throw new AppError('Summary is required.', {
      code: 'INVALID_SESSION_SUMMARY',
      statusCode: 400,
    });
  }

  if (summary.length > 500) {
    throw new AppError('Summary must not exceed 500 characters.', {
      code: 'INVALID_SESSION_SUMMARY',
      statusCode: 400,
    });
  }

  return summary;
};

const parseSessionSearchQuery = (value: unknown): string => {
  const query = readOptionalString(value) ?? '';
  if (query.length < 2) {
    throw new AppError('Query must be at least 2 characters', {
      code: 'INVALID_SEARCH_QUERY',
      statusCode: 400,
    });
  }

  return query;
};

const parseSessionSearchLimit = (value: unknown): number => {
  const raw = readOptionalString(value);
  if (!raw) {
    return 50;
  }

  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) {
    throw new AppError('limit must be a valid integer.', {
      code: 'INVALID_QUERY_PARAMETER',
      statusCode: 400,
    });
  }

  return Math.max(1, Math.min(parsed, 100));
};

const parseBoundedIntegerQuery = <T extends number | null>(
  value: unknown,
  name: string,
  fallback: T,
  minimum: number,
  maximum = Number.MAX_SAFE_INTEGER,
): number | T => {
  const raw = readOptionalString(value);
  if (raw === undefined) {
    return fallback;
  }

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new AppError(`${name} must be an integer between ${minimum} and ${maximum}.`, {
      code: 'INVALID_QUERY_PARAMETER',
      statusCode: 400,
    });
  }

  return parsed;
};

/**
 * The model write body: `model`, the picker's generic `modelProviderId`, or an
 * agy `serviceProfileId`. Built-in rows share `model`, so the binding id is what
 * tells two offers apart; validating it is the service's job.
 */
const parseSessionModelPayload = (
  payload: unknown,
): { model: string; modelProviderId?: string; serviceProfileId?: string } => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const model = readOptionalString(body.model);
  if (!model) {
    throw new AppError('model is required.', {
      code: 'MODEL_REQUIRED',
      statusCode: 400,
    });
  }

  const modelProviderId = readOptionalString(body.modelProviderId);
  const serviceProfileId = readOptionalString(body.serviceProfileId);
  return { model, ...(modelProviderId ? { modelProviderId } : {}), ...(serviceProfileId ? { serviceProfileId } : {}) };
};

const parseSessionEffortPayload = (payload: unknown): string => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const effort = readOptionalString(body.effort);
  if (!effort) {
    throw new AppError('effort is required.', {
      code: 'EFFORT_REQUIRED',
      statusCode: 400,
    });
  }

  if (effort.length > 32) {
    throw new AppError('effort must be 32 characters or fewer.', {
      code: 'INVALID_EFFORT',
      statusCode: 400,
    });
  }

  return effort;
};

/** The lifecycle-mode vocabulary: the shared `HostMode` union in runtime form, so a typo answers `LIFECYCLE_MODE_UNKNOWN`. */
const HOST_MODES: readonly HostMode[] = ['per-run', 'resident'];

/**
 * Reads an OPTIONAL lifecycle mode from a creation body. Absent/blank reads as
 * `undefined` so the provider default applies; a present non-mode is refused here
 * with the transport's own code instead of being silently dropped by the service.
 */
const readOptionalLifecycleMode = (value: unknown): HostMode | undefined => {
  const mode = readOptionalString(value);
  if (mode === undefined) {
    return undefined;
  }
  if (!HOST_MODES.includes(mode as HostMode)) {
    throw new AppError(`lifecycleMode must be one of: ${HOST_MODES.join(', ')}.`, {
      code: 'LIFECYCLE_MODE_UNKNOWN',
      statusCode: 400,
    });
  }
  return mode as HostMode;
};

const parseLifecycleModePayload = (payload: unknown): HostMode => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const mode = readOptionalString(body.mode);
  if (!mode || !HOST_MODES.includes(mode as HostMode)) {
    throw new AppError(`mode must be one of: ${HOST_MODES.join(', ')}.`, {
      code: 'LIFECYCLE_MODE_UNKNOWN',
      statusCode: 400,
    });
  }

  return mode as HostMode;
};

const parseModelRecordId = (value: unknown): number => {
  const rawRecordId = readPathParam(value, 'recordId').trim();
  if (!/^\d+$/.test(rawRecordId)) {
    throw new AppError('recordId must be a positive integer.', {
      code: 'INVALID_MODEL_RECORD_ID',
      statusCode: 400,
    });
  }

  const recordId = Number.parseInt(rawRecordId, 10);
  if (!Number.isSafeInteger(recordId) || recordId < 1) {
    throw new AppError('recordId must be a positive integer.', {
      code: 'INVALID_MODEL_RECORD_ID',
      statusCode: 400,
    });
  }

  return recordId;
};

/** Structural parse of `config`; allowlist and duplicate rules live in the service. */
const parseModelConfigPayload = (raw: unknown): ProviderModelConfig | null | undefined => {
  if (raw === undefined || raw === null) {
    return raw;
  }
  const env = (raw as { env?: unknown }).env;
  if (typeof raw !== 'object' || !Array.isArray(env)) {
    throw new AppError('config.env must be an array.', { code: 'INVALID_MODEL_CONFIG', statusCode: 400 });
  }
  const codexProviderId = (raw as { codexProviderId?: unknown }).codexProviderId;
  if (codexProviderId !== undefined && typeof codexProviderId !== 'string') {
    throw new AppError('config.codexProviderId must be a string.', {
      code: 'INVALID_MODEL_CONFIG',
      statusCode: 400,
    });
  }
  const rows = env.map((entry): ProviderModelEnvRow => {
    const row = (entry ?? {}) as Record<string, unknown>;
    const kinds = ['value', 'secret', 'envref', 'unset'];
    if (
      typeof row.key !== 'string' || !row.key
      || typeof row.kind !== 'string' || !kinds.includes(row.kind)
      || (row.value !== undefined && typeof row.value !== 'string')
    ) {
      throw new AppError('config.env rows must be {key, kind, value?}.', {
        code: 'INVALID_MODEL_CONFIG',
        statusCode: 400,
      });
    }
    return row.value === undefined
      ? { key: row.key, kind: row.kind as ProviderModelEnvRow['kind'] }
      : { key: row.key, kind: row.kind as ProviderModelEnvRow['kind'], value: row.value };
  });
  return {
    ...(codexProviderId === undefined ? {} : { codexProviderId }),
    env: rows,
  };
};

/** Structural parse of `effort`; provider vocabulary is the service's job; `null`/empty clears. */
const parseCustomProviderModelEffort = (raw: unknown): CustomProviderModelEffort | null | undefined => {
  if (raw === undefined || raw === null) return raw;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new AppError('effort must be an object or null.', { code: 'INVALID_MODEL_EFFORT', statusCode: 400 });
  const body = raw as { values?: unknown; default?: unknown };
  if (!Array.isArray(body.values)) throw new AppError('effort.values must be an array.', { code: 'INVALID_MODEL_EFFORT', statusCode: 400 });
  if (body.values.length > 32) throw new AppError('effort.values must have at most 32 entries.', { code: 'INVALID_MODEL_EFFORT', statusCode: 400 });
  if (!body.values.every((value) => typeof value === 'string' && value.trim() !== '')) throw new AppError('effort.values must be non-empty strings.', { code: 'INVALID_MODEL_EFFORT', statusCode: 400 });
  const values = body.values as string[];
  if (new Set(values).size !== values.length) throw new AppError('effort.values must not contain duplicates.', { code: 'INVALID_MODEL_EFFORT', statusCode: 400 });
  if (values.length === 0) return null;
  if (body.default !== undefined && (typeof body.default !== 'string' || !values.includes(body.default))) throw new AppError('effort.default must be one of effort.values.', { code: 'INVALID_MODEL_EFFORT', statusCode: 400 });
  return body.default === undefined ? { values } : { values, default: body.default };
};

const parseCustomProviderModelPayload = (payload: unknown): CustomProviderModelInput => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const model = readOptionalString(body.model);
  const id = readOptionalString(body.id);
  if (!model) {
    throw new AppError('model is required.', {
      code: 'MODEL_NAME_REQUIRED',
      statusCode: 400,
    });
  }
  if (!id) {
    throw new AppError('id is required.', {
      code: 'MODEL_ID_REQUIRED',
      statusCode: 400,
    });
  }
  if (model.length > 80) {
    throw new AppError('model must be 80 characters or fewer.', {
      code: 'MODEL_NAME_TOO_LONG',
      statusCode: 400,
    });
  }
  if (id.length > 200 || /\s/.test(id)) {
    throw new AppError('id must be 200 characters or fewer and cannot contain whitespace.', {
      code: 'INVALID_MODEL_ID',
      statusCode: 400,
    });
  }

  const config = parseModelConfigPayload(body.config);
  const effort = parseCustomProviderModelEffort(body.effort);
  return {
    model,
    id,
    ...(config === undefined ? {} : { config }),
    ...(effort === undefined ? {} : { effort }),
  };
};

router.get(
  '/:provider/auth/status',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const status = await providerAuthService.getProviderAuthStatus(provider);
    res.json(createApiSuccessResponse(status));
  }),
);

router.get(
  '/:provider/models',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    // `?refresh=1` forces a rediscovery (for agy, per service profile via
    // `&profile=<id>`) instead of serving the adapter's cached list; a normal
    // read keeps the TTL + single-flight behaviour. Both `1` and `true` mean
    // "force"; anything else (including absent) is a normal read. `reason` is
    // log-only.
    const refreshValue = readOptionalString(req.query.refresh);
    const refresh = refreshValue === '1' || refreshValue === 'true';
    const profileId = readOptionalString(req.query.profile);
    const reason = readOptionalString(req.query.reason);
    const models = await providerModelsService.getProviderModels(provider, {
      refresh,
      profileId,
      reason,
      ownerUserId: authenticatedUserId(req) ?? undefined,
    });
    res.json(createApiSuccessResponse({ provider, models }));
  }),
);

router.post(
  '/:provider/models',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const input = parseCustomProviderModelPayload(req.body);
    const result = await providerModelsService.createCustomModel(provider, input);
    res.status(201).json(createApiSuccessResponse({ provider, ...result }));
  }),
);

/**
 * Copies a stored custom model into a new one. Same body/envelope as create; the
 * service reads the source row so an omitted `config` copies it whole (blank secret
 * rows keep the source value) and an omitted `effort` inherits the source declaration.
 */
router.post(
  '/:provider/models/:recordId/duplicate',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const recordId = parseModelRecordId(req.params.recordId);
    const input = parseCustomProviderModelPayload(req.body);
    const result = await providerModelsService.duplicateCustomModel(provider, recordId, input);
    res.status(201).json(createApiSuccessResponse({ provider, ...result }));
  }),
);

router.patch(
  '/:provider/models/:recordId',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const recordId = parseModelRecordId(req.params.recordId);
    const input = parseCustomProviderModelPayload(req.body);
    const result = await providerModelsService.updateCustomModel(provider, recordId, input);
    res.json(createApiSuccessResponse({ provider, ...result }));
  }),
);

router.delete(
  '/:provider/models/:recordId',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const recordId = parseModelRecordId(req.params.recordId);
    const result = await providerModelsService.deleteCustomModel(provider, recordId);
    res.json(createApiSuccessResponse({ provider, ...result }));
  }),
);

/**
 * Reports the model a session uses plus its recorded effort and permission mode.
 * `requestedModel` is the client's fallback for an unsent session; `permissionMode`
 * has none — it is the recorded mode or null, never an invented one.
 */
router.get(
  '/:provider/sessions/:sessionId/active-model',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const sessionId = parseSessionId(req.params.sessionId);
    assertDshSessionOwner(req, sessionId);
    const requestedModel = readOptionalString(req.query.requestedModel);
    const result = await providerModelsService.resolveSessionModel(provider, {
      sessionId,
      requestedModel,
    });
    // A stale agy `(profile, model)` pair is stated, not presented as normal.
    const selection = await agyModelRepairService.readModelSelection(provider, sessionId);
    res.json(createApiSuccessResponse({ ...result, ...selection }));
  }),
);

router.post(
  '/:provider/sessions/:sessionId/active-model',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const sessionId = parseSessionId(req.params.sessionId);
    assertDshSessionOwner(req, sessionId);
    const payload = parseSessionModelPayload(req.body);
    const { stored, serviceProfileId } = await recordSessionModelSelection(provider, sessionId, payload, {
      ...providerModelsService,
      sessionProfileBinding: sessionProfileBindingDb,
    });
    // A session row only exists once the gateway has allocated one. Report the
    // selection back either way so the client can hold it until the first send;
    // with no row there is no recorded permission mode either, so it answers null.
    res.json(createApiSuccessResponse({
      ...(stored ?? {
        provider,
        sessionId,
        model: payload.model,
        effort: null,
        permissionMode: null,
        // No row yet, so no binding has been recorded either; the first send
        // that reaches a row is what writes one.
        modelProviderId: null,
        modelProviderProblem: null,
        source: 'session' as const,
      }),
      ...(serviceProfileId ? { serviceProfileId } : {}),
    }));
  }),
);

/** Records the reasoning-effort choice for one app session. */
router.post(
  '/:provider/sessions/:sessionId/active-effort',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const sessionId = parseSessionId(req.params.sessionId);
    assertDshSessionOwner(req, sessionId);
    const effort = parseSessionEffortPayload(req.body);
    const stored = providerModelsService.setSessionEffort(provider, sessionId, effort);
    // Mirror active-model behavior for a composer that picked an effort just
    // before the session gateway created its row.
    res.json(createApiSuccessResponse(
      stored ?? { provider, sessionId, effort, source: 'session' as const },
    ));
  }),
);

/**
 * Repairs one resident session left in the pre-provenance `default` posture
 * (`lifecycle_mode='resident'`, `mode_source='legacy'`, `permission_mode='default'`).
 * The service refuses every other shape, so this never overwrites an explicit mode,
 * and the read path never repairs. The answer states the before/after readings.
 */
router.post(
  '/:provider/sessions/:sessionId/permission-mode-repair',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const sessionId = parseSessionId(req.params.sessionId);
    assertDshSessionOwner(req, sessionId);
    const result = providerModelsService.repairLegacyResidentPermissionMode(provider, sessionId);
    if (!result) {
      throw new AppError(`Session "${sessionId}" was not found.`, {
        code: 'SESSION_NOT_FOUND',
        statusCode: 404,
      });
    }
    res.json(createApiSuccessResponse(result));
  }),
);

/**
 * Records the lifecycle-mode preference for one app session. A mode change can end a
 * live host, so the service moves it out of the way before storing the preference.
 * The route validates transport only (`LIFECYCLE_MODE_UNKNOWN`); the service's
 * `LIFECYCLE_MODE_NOT_SUPPORTED` / `LIFECYCLE_MODE_HOST_BUSY` travel through the
 * error middleware.
 */
router.put(
  '/:provider/sessions/:sessionId/lifecycle-mode',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const sessionId = parseSessionId(req.params.sessionId);
    assertDshSessionOwner(req, sessionId);
    const mode = parseLifecycleModePayload(req.body);
    const result = sessionsService.switchSessionLifecycleMode(provider, sessionId, mode);
    res.json(createApiSuccessResponse(result));
  }),
);

// ----------------- Skills routes -----------------
router.get(
  '/:provider/skills',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const workspacePath = readOptionalString(req.query.workspacePath);
    const skills = await providerSkillsService.listProviderSkills(provider, { workspacePath });
    res.json(createApiSuccessResponse({ provider, skills }));
  }),
);

router.post(
  '/:provider/skills',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const input = parseProviderSkillCreatePayload(req.body);
    const skills = await providerSkillsService.addProviderSkills(provider, input);
    res.json(createApiSuccessResponse({ provider, skills }));
  }),
);

router.delete(
  '/:provider/skills/:directoryName',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const result = await providerSkillsService.removeProviderSkill(provider, {
      directoryName: readPathParam(req.params.directoryName, 'directoryName'),
    });
    res.json(createApiSuccessResponse(result));
  }),
);

// ----------------- Commands routes -----------------
/**
 * The provider's own slash commands (agy: the ACP `available_commands_update`
 * list). `?sessionId=` narrows the answer to one resident conversation; without
 * it the service answers the de-duplicated union of every resident session, so
 * the composer needs one request and no session id.
 */
router.get(
  '/:provider/commands',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const sessionId = readOptionalString(req.query.sessionId);
    if (sessionId) assertDshSessionOwner(req, sessionId);
    const commands = await providerCommandsService.listProviderCommands(provider, { sessionId });
    res.json(createApiSuccessResponse({ provider, commands }));
  }),
);

// ----------------- MCP routes -----------------
router.get(
  '/:provider/mcp/servers',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const workspacePath = readOptionalString(req.query.workspacePath);
    const scope = parseMcpScope(req.query.scope);

    if (scope) {
      const servers = await providerMcpService.listProviderMcpServersForScope(provider, scope, { workspacePath });
      res.json(createApiSuccessResponse({ provider, scope, servers }));
      return;
    }

    const groupedServers = await providerMcpService.listProviderMcpServers(provider, { workspacePath });
    res.json(createApiSuccessResponse({ provider, scopes: groupedServers }));
  }),
);

router.post(
  '/:provider/mcp/servers',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const payload = parseMcpUpsertPayload(req.body);
    const server = await providerMcpService.upsertProviderMcpServer(provider, payload);
    res.status(201).json(createApiSuccessResponse({ server }));
  }),
);

router.delete(
  '/:provider/mcp/servers/:name',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const scope = parseMcpScope(req.query.scope);
    const workspacePath = readOptionalString(req.query.workspacePath);
    const result = await providerMcpService.removeProviderMcpServer(provider, {
      name: readPathParam(req.params.name, 'name'),
      scope,
      workspacePath,
    });
    res.json(createApiSuccessResponse(result));
  }),
);

router.post(
  '/mcp/servers/global',
  asyncHandler(async (req: Request, res: Response) => {
    const payload = parseMcpUpsertPayload(req.body);
    if (payload.scope === 'local') {
      throw new AppError('Global MCP add supports only "user" or "project" scopes.', {
        code: 'INVALID_GLOBAL_MCP_SCOPE',
        statusCode: 400,
      });
    }

    const results = await providerMcpService.addMcpServerToAllProviders({
      ...payload,
      scope: payload.scope === 'user' ? 'user' : 'project',
    });
    res.status(201).json(createApiSuccessResponse({ results }));
  }),
);

router.get(
  '/capabilities',
  asyncHandler(async (_req: Request, res: Response) => {
    res.json(createApiSuccessResponse({
      providers: providerCapabilitiesService.listAllProviderCapabilities(),
    }));
  }),
);

router.get(
  '/:provider/capabilities',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    res.json(createApiSuccessResponse(
      providerCapabilitiesService.getProviderCapabilities(provider),
    ));
  }),
);

/**
 * Per-session approval digest: pending count, settled count and the
 * `decidedBy` distribution. `?sessionId=` narrows the answer; a provider or
 * session with no reading answers an empty `sessions` list, never an error.
 * Thin on purpose — parsing and response translation only.
 */
router.get(
  '/:provider/approvals',
  asyncHandler(async (req: Request, res: Response) => {
    const provider = parseProvider(req.params.provider);
    const rawSessionId = readOptionalString(req.query.sessionId);
    const sessionId = rawSessionId ? parseSessionId(rawSessionId) : null;
    res.json(createApiSuccessResponse(
      providerApprovalsService.readApprovals(provider, { sessionId }),
    ));
  }),
);

// ----------------- Session routes -----------------
/**
 * Reads the launch selection a session-gateway call may state. Every field is
 * optional and blank reads as absent; `model` is validated against the provider
 * catalog before the row exists, so an unknown id cannot launch a wrong default.
 */
const parseSessionLaunchSelection = (payload: unknown): SessionLaunchSelection => {
  if (!payload || typeof payload !== 'object') {
    throw new AppError('Request body must be an object.', {
      code: 'INVALID_REQUEST_BODY',
      statusCode: 400,
    });
  }

  const body = payload as Record<string, unknown>;
  const model = readOptionalString(body.model);
  const modelProviderId = readOptionalString(body.modelProviderId);
  const serviceProfileId = readOptionalString(body.serviceProfileId);
  const effort = readOptionalString(body.effort);
  const permissionMode = readOptionalString(body.permissionMode);
  // The lifecycle selection is checked against the same vocabulary the
  // dedicated lifecycle route uses, so a typo is the transport's
  // `LIFECYCLE_MODE_UNKNOWN` rather than something the creation service has to
  // guess about. Whether the PROVIDER implements the mode is the service's
  // refusal (`LIFECYCLE_MODE_NOT_SUPPORTED`).
  const lifecycleMode = readOptionalLifecycleMode(body.lifecycleMode);

  return {
    ...(model ? { model } : {}),
    ...(modelProviderId ? { modelProviderId } : {}),
    ...(serviceProfileId ? { serviceProfileId } : {}),
    ...(effort ? { effort } : {}),
    ...(permissionMode ? { permissionMode } : {}),
    ...(lifecycleMode ? { lifecycleMode } : {}),
  };
};

/**
 * Session gateway entry point: allocates the stable app-facing session id for
 * a brand-new chat. The frontend must call this before the first `chat.send`
 * so the session id in the URL, the store, and the websocket all agree from
 * the very first message — there is no client-visible session-id handoff.
 *
 * The optional `model`/`effort`/`permissionMode` state the launch selection the
 * session is created WITH. They belong on THIS call rather than only on the first
 * send because not every session's first turn is a composer send: Live Voice
 * delivers its first utterance through the relay's `session_send`, and an MCP
 * caller through `session_create` — neither carries a model, so a session whose
 * selection was never stated here has none, and runs the provider CLI's default.
 */
router.post(
  '/sessions',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const provider = parseProvider(body.provider);
    const projectPath = typeof body.projectPath === 'string' ? body.projectPath : '';
    const initialMessage = typeof body.initialMessage === 'string' ? body.initialMessage : '';
    const selection = parseSessionLaunchSelection(body);
    const ownerUserId = authenticatedUserId(req);
    // Validated before the row exists, so a refused model leaves nothing behind.
    await prepareSessionLaunchSelection(provider, selection, providerModelsService, ownerUserId);
    const result = sessionsService.createAppSession(provider, projectPath, initialMessage, selection, ownerUserId);
    // Provider-owned: the strategy decides whether launch metadata is persisted.
    bindProviderLaunchMetadata(provider, result.sessionId, selection);
    res.status(201).json(createApiSuccessResponse(result));
  }),
);

/**
 * Freezes the Conversations facet into a server-side selection token. The
 * browser sends the facet it is showing, never "the 40 rows I loaded".
 */
router.post(
  '/sessions/selection',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = sessionsService.createSessionSelection(
      {
        untitled: body.untitled === true,
        ephemeralProjects: body.ephemeralProjects === true,
        olderThanDays: typeof body.olderThanDays === 'number' ? body.olderThanDays : undefined,
        provider: typeof body.provider === 'string' ? body.provider : null,
        projectId: typeof body.projectId === 'string' ? body.projectId : null,
      },
      authenticatedUserId(req) ?? undefined,
    );
    res.json(createApiSuccessResponse(result));
  }),
);

router.post(
  '/sessions/bulk',
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const result = await sessionsService.bulkMaintainSessions(
      {
        selectionToken: typeof body.selectionToken === 'string' ? body.selectionToken : undefined,
        sessionIds: Array.isArray(body.sessionIds)
          ? body.sessionIds.filter((entry): entry is string => typeof entry === 'string')
          : undefined,
        action: body.action === 'delete' ? 'delete' : 'archive',
        deletedFromDisk: body.deletedFromDisk !== false,
      },
      authenticatedUserId(req) ?? undefined,
    );
    res.json(createApiSuccessResponse(result));
  }),
);

router.get(
  '/sessions/running',
  asyncHandler(async (req: Request, res: Response) => {
    const sessions = sessionsService.listRunningSessions(authenticatedUserId(req) ?? -1);
    res.json(createApiSuccessResponse({ sessions }));
  }),
);

router.get(
  '/sessions/recent',
  asyncHandler(async (req: Request, res: Response) => {
    const limit = parseBoundedIntegerQuery(req.query.limit, 'limit', 40, 1, 100);
    const offset = parseBoundedIntegerQuery(req.query.offset, 'offset', 0, 0);
    const page = sessionsService.listRecentSessions(limit, offset, authenticatedUserId(req) ?? -1);
    res.json(createApiSuccessResponse(page));
  }),
);

router.get(
  '/sessions/archived',
  asyncHandler(async (req: Request, res: Response) => {
    const sessions = sessionsService.listArchivedSessions(authenticatedUserId(req) ?? -1);
    res.json(createApiSuccessResponse({ sessions }));
  }),
);

router.get(
  '/sessions/:sessionId/provider-id',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    assertDshSessionOwner(req, sessionId);
    const providerSessionId = sessionsService.getProviderSessionId(sessionId);
    res.json(createApiSuccessResponse({ sessionId: providerSessionId }));
  }),
);

router.get(
  '/sessions/:sessionId/token-usage',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    assertDshSessionOwner(req, sessionId);
    // A discussion's app id has no sessions row; its spend is not a `/cost` target. Answer the
    // first-class zero reading instead of a 404, so opening the page never reports a missing session.
    if ((await discussionSessionFor(sessionId)) !== null) {
      res.json(createApiSuccessResponse({
        used: 0,
        inputTokens: 0,
        outputTokens: 0,
        sessionSpend: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        breakdown: { input: 0, output: 0 },
      }));
      return;
    }
    const result = await providerTokenUsageService.getSessionTokenUsage(sessionId);
    res.json(createApiSuccessResponse(result));
  }),
);

// Must stay registered after the static and session-specific routes so their
// literals never match the generic `:sessionId` parameter.
router.get(
  '/sessions/:sessionId',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    assertDshSessionOwner(req, sessionId);
    const discussion = await discussionSessionFor(sessionId);
    if (discussion !== null) {
      res.json(createApiSuccessResponse(discussionDetails(discussion)));
      return;
    }
    const result = sessionsService.getSessionDetailsById(sessionId);
    res.json(createApiSuccessResponse(result));
  }),
);

router.delete(
  '/sessions/:sessionId',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    assertDshSessionOwner(req, sessionId);
    const force = parseOptionalBooleanQuery(req.query.force, 'force') ?? false;
    const deletedFromDisk = parseOptionalBooleanQuery(req.query.deletedFromDisk, 'deletedFromDisk') ?? force;
    const result = await sessionsService.deleteOrArchiveSessionById(sessionId, {
      force,
      deletedFromDisk,
    });
    res.json(createApiSuccessResponse(result));
  }),
);

router.post(
  '/sessions/:sessionId/restore',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    assertDshSessionOwner(req, sessionId);
    const result = sessionsService.restoreSessionById(sessionId);
    res.json(createApiSuccessResponse(result));
  }),
);

router.post(
  '/sessions/:sessionId/fork',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    assertDshSessionOwner(req, sessionId);
    const result = await sessionsService.forkSessionById(sessionId, parseSessionForkPayload(req.body));
    res.status(201).json(createApiSuccessResponse(result));
  }),
);

router.put(
  '/sessions/:sessionId',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    assertDshSessionOwner(req, sessionId);
    const summary = parseSessionRenameSummary(req.body);
    const result = await sessionsService.renameSessionById(sessionId, summary);
    res.json(createApiSuccessResponse(result));
  }),
);

/**
 * Default and maximum half-widths of an `around` message window, in messages.
 *
 * The default is the neighborhood the transcript draws around a jump target; the
 * cap keeps one caller from asking the server to serialize an entire
 * thousand-message session in a single response. Both edges are independent, so
 * `before=0` is a legal "this message and what follows it" read.
 */
const WINDOW_DEFAULT_BEFORE = 20;
const WINDOW_DEFAULT_AFTER = 20;
const WINDOW_MAX_SIDE = 200;

router.get(
  '/sessions/:sessionId/messages',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    assertDshSessionOwner(req, sessionId);
    const aroundId = readOptionalString(req.query.around);

    // The browser asking for this session's transcript IS the user opening the
    // session: neither this route nor the outline route is called speculatively
    // (see the task record's Finding). Recording happens on the request, before
    // the read, so the pointer names the session being opened even when the
    // transcript itself is empty.
    uiLastOpenedSessionService.recordOpenedSession(sessionId);

    // `around` selects the neighborhood read (a window centered on one message
    // id); everything else is the unchanged tail page. When `around` is present
    // `limit`/`offset` are ignored on purpose — the window's shape is
    // `before`/`after`, and honoring both would make the two reads fight over the
    // same slice.
    if (aroundId !== undefined) {
      const before = parseBoundedIntegerQuery(req.query.before, 'before', WINDOW_DEFAULT_BEFORE, 0, WINDOW_MAX_SIDE);
      const after = parseBoundedIntegerQuery(req.query.after, 'after', WINDOW_DEFAULT_AFTER, 0, WINDOW_MAX_SIDE);
      const result = await sessionsService.fetchWindowAround(sessionId, { aroundId, before, after });
      res.json(createApiSuccessResponse(result));
      return;
    }

    const limit = parseBoundedIntegerQuery(req.query.limit, 'limit', null, 0);
    const offset = parseBoundedIntegerQuery(req.query.offset, 'offset', 0, 0);

    // A discussion is read under its APP id from the forked transcript; the app id never
    // enters the sessions table, so this is the one place the two identities meet.
    const discussion = await discussionSessionFor(sessionId);
    if (discussion !== null) {
      res.json(createApiSuccessResponse(await readDiscussionMessages(discussion, sessionId, limit, offset)));
      return;
    }

    const result = await sessionsService.fetchHistory(sessionId, {
      limit,
      offset,
    });
    res.json(createApiSuccessResponse(result));
  }),
);

/**
 * The navigation rail's index of a conversation: every user turn, in absolute
 * order, read from the same full history as the messages route above. It takes
 * no query parameters — the rail needs the whole index, not a page — and it
 * shares the messages route's auth by living in this router under the same
 * `/api/providers` mount as everything else here.
 */
router.get(
  '/sessions/:sessionId/outline',
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = parseSessionId(req.params.sessionId);
    assertDshSessionOwner(req, sessionId);
    // The outline route is the second face of the same signal: the chat view
    // fetches the input outline only for the session it has open, so it is
    // recorded as opened here too. The write is idempotent — opening an already
    // open session only moves its `opened_at`.
    uiLastOpenedSessionService.recordOpenedSession(sessionId);
    const discussion = await discussionSessionFor(sessionId);
    if (discussion !== null) {
      res.json(createApiSuccessResponse(await readDiscussionOutline(discussion, sessionId)));
      return;
    }
    const result = await sessionsService.fetchOutline(sessionId);
    res.json(createApiSuccessResponse(result));
  }),
);

router.get('/search/sessions', asyncHandler(async (req: Request, res: Response) => {
  const query = parseSessionSearchQuery(req.query.q);
  const limit = parseSessionSearchLimit(req.query.limit);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  let closed = false;
  const abortController = new AbortController();
  req.on('close', () => {
    closed = true;
    abortController.abort();
  });

  try {
    await sessionConversationsSearchService.search({
      query,
      limit,
      dshOwnerUserId: authenticatedUserId(req) ?? undefined,
      signal: abortController.signal,
      onTitleResults: (titleResults) => {
        if (!closed) {
          res.write(`event: title-results\ndata: ${JSON.stringify({ titleResults })}\n\n`);
        }
      },
      onProgress: ({ projectResult, totalMatches, scannedProjects, totalProjects }) => {
        if (closed) {
          return;
        }

        if (projectResult) {
          res.write(`event: result\ndata: ${JSON.stringify({ projectResult, totalMatches, scannedProjects, totalProjects })}\n\n`);
          return;
        }

        res.write(`event: progress\ndata: ${JSON.stringify({ totalMatches, scannedProjects, totalProjects })}\n\n`);
      },
    });

    if (!closed) {
      res.write('event: done\ndata: {}\n\n');
    }
  } catch (error) {
    console.error('Error searching conversations:', error);
    if (!closed) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: 'Search failed' })}\n\n`);
    }
  } finally {
    if (!closed) {
      res.end();
    }
  }
}));

registerAgyProfileSessionRoutes(router);

export default router;
