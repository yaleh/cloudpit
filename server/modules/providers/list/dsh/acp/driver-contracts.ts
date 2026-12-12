import type { ApprovalRequestsService } from '@/modules/providers/shared/base/approval-requests.service.js';
import type { IProviderHostDriver, IProviderHostDriverSink } from '@/shared/interfaces.js';
import type { AnyRecord, ProcessHost } from '@/shared/types.js';
import {
  AppError,
  errorMessage,
  readOptionalString,
} from '@/shared/utils.js';

import type { DshAcpHost, DshAcpProfileSnapshot, DshPermissionDecision } from './host.js';
import type { DshResidentSession, DshTurnOutcome } from './session-state.js';

export const DSH_ACP_CWD_MISMATCH_CODE = 'DSH_ACP_CWD_MISMATCH';
export const DSH_ACP_NO_SESSION_ID_CODE = 'DSH_ACP_NO_SESSION_ID';
export const DSH_HOST_NOT_STARTED_CODE = 'DSH_HOST_NOT_STARTED';
export const DSH_HOST_NOT_FOUND_CODE = 'DSH_HOST_NOT_FOUND';
export const DSH_HOST_PORT_MISSING_CODE = 'DSH_HOST_PORT_MISSING';
export const DSH_SERVICE_PROFILE_UNKNOWN_CODE = 'DSH_SERVICE_PROFILE_UNKNOWN';

export type DshHostPort = {
  bindSession(input: {
    provider: 'dsh';
    mode: 'resident';
    appSessionId: string;
    driver: IProviderHostDriver;
    scopeKey: string;
  }): Promise<{ ok: true; hostId: string } | { ok: false; code: string; existingHostId?: string | null }>;
  liveHostForSession(appSessionId: string): ProcessHost | null;
};

export type DshHostDriverLaunchOptions = {
  command?: string;
  commandArgs?: readonly string[];
  env?: NodeJS.ProcessEnv;
  patchPath?: string;
};

export type DshHostDriverOptions = {
  dshHome: string;
  readProfile?: (ownerUserId: number) => DshAcpProfileSnapshot;
  launch?: DshHostDriverLaunchOptions;
  hostPort?: DshHostPort | null;
  permissionDecision?: DshPermissionDecision;
  connectedClientCount?: () => number;
  approvalTimeoutMs?: number;
  approvalRequests?: ApprovalRequestsService;
  recordConfigOptions?: (configOptions: unknown[], ownerUserId: number) => void;
  requestTimeoutMs?: number;
  /** Idle window for `session/prompt`; unset ⇒ env override, then 120 s. */
  promptIdleTimeoutMs?: number;
  /** No-progress ceiling for `session/prompt`; unset ⇒ env override, then 10 min. */
  promptCeilingMs?: number;
  interruptGraceMs?: number;
  closeRequestMs?: number;
  closeGraceMs?: number;
  closeKillMs?: number;
  defaultModelProviderId?: string;
};

export type DshHostEntry = {
  host: ProcessHost;
  process: DshAcpHost;
  sink: IProviderHostDriverSink | null;
  ownerUserId: number;
};

export type DshPendingLaunch = {
  cwd: string | null;
  providerSessionId: string | null;
};

export const DEFAULT_INTERRUPT_GRACE_MS = 1_000;
export const DEFAULT_CLOSE_REQUEST_MS = 750;
export const DEFAULT_MODEL_PROVIDER_ID = 'deepseek-official';

export const delay = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

export const resolveTurnCwd = (options: AnyRecord | undefined, fallback: string | null): string => (
  readOptionalString(options?.cwd)
  ?? readOptionalString(options?.projectPath)
  ?? fallback
  ?? process.cwd()
);

export const readModelProviderId = (session: DshResidentSession): string | null => {
  for (const option of session.configOptions) {
    const id = readOptionalString(option.id);
    const category = readOptionalString(option.category);
    if (id !== 'model' && category !== 'model') continue;
    const current = readOptionalString(option.currentValue);
    if (!current) return null;
    if (!current.startsWith('[')) return null;
    try {
      const parsed = JSON.parse(current) as unknown;
      if (Array.isArray(parsed)) {
        const first = parsed.find((entry): entry is string => typeof entry === 'string');
        return first ?? null;
      }
    } catch {
      return null;
    }
  }
  return null;
};

export const cwdMismatch = (session: DshResidentSession, cwd: string): AppError => new AppError(
  `DSH ACP session ${session.providerSessionId ?? session.appSessionId} is bound to a different cwd.`,
  {
    code: DSH_ACP_CWD_MISMATCH_CODE,
    statusCode: 409,
    details: { appSessionId: session.appSessionId, expectedCwd: session.cwd, requestedCwd: cwd },
  },
);

export const turnFailure = (error: unknown): DshTurnOutcome['error'] => ({
  message: errorMessage(error),
  ...(error instanceof AppError ? { code: error.code } : {}),
});
