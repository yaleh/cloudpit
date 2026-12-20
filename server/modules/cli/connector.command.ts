/**
 * `cloudpit connector` foreground orchestration.
 *
 * Startup half: argument/config parsing, release identity, device flow and
 * credential loading, SHA-256-verified binary resolution. The running session
 * (tunnel, lifecycle, heartbeat, signals) lives in `connector.session.ts`.
 */
import {
  DeviceFlowError,
  createCloudWiring,
  describeDeviceFlowError,
  redactHeartbeatSecrets,
  type CloudWiring,
  type ResolvedCloudflaredBinary,
  type StoredConnectorCredentials,
} from '../cloud/index.js';

import {
  computeConnectorReleaseIdentity,
  ConnectorConfigError,
  parseConnectorArguments,
  resolveConnectorConfig,
  textOf,
  type ParsedConnectorArguments,
  type ResolvedConnectorConfig,
} from './connector.config.js';
import { runConnectorSession, type ConnectorCommandDependencies } from './connector.session.js';
import { defaultResolveBinary, defaultSignals } from './connector.tunnel.js';

export type { ConnectorCommandDependencies } from './connector.session.js';

const STARTUP_STOPPED = Symbol('connector-startup-stopped');

function connectorHelpText(): string {
  return `Usage:
  cloudpit connector --config <path> --hub <origin>
  cloudpit connector --version

Options:
  --config <path>                    JSON config (instanceName, machineId, hubUrl, credentialsPath, cloudflaredBinaryPath)
  --hub <origin>                     Control-plane origin or full .../api/connector base URL
  --instance-name <name>             Override config instanceName
  --machine-id <id>                  Override config machineId
  --credentials-path <path>          Override config credentialsPath
  --cloudflared-binary-path <path>   Override config cloudflaredBinaryPath
  --version                          Print the release identity JSON and exit
  -h, --help                         Show this help

The hub address resolves --hub > config hubUrl > PITLANE_BASE_URL > the shipped
default, so --hub is optional when a lower source exists. The foreground command
prints one DEVICE_AUTHORIZATION: {...} line, waits for approval, persists
credentials at 0600, runs cloudflared and the heartbeat.`;
}

export function createConnectorCommand(
  dependencies: ConnectorCommandDependencies,
): { execute(argumentsList: string[]): Promise<number> } {
  const output = dependencies.output;
  const environment = dependencies.environment ?? process.env;
  const applicationRoot = dependencies.applicationRoot ?? process.cwd();
  const clientVersion = dependencies.version ?? environment.CLOUDPIT_VERSION?.trim() ?? 'dev';

  async function execute(argumentsList: string[]): Promise<number> {
    let parsed: ParsedConnectorArguments;
    try {
      parsed = parseConnectorArguments(argumentsList);
    } catch (error) {
      output.error(`connector: ${textOf(error)}`);
      return 2;
    }
    if (parsed.mode === 'help') {
      output.log(connectorHelpText());
      return 0;
    }
    if (parsed.mode === 'version') {
      try {
        const identity = (dependencies.readReleaseIdentity ?? (() => computeConnectorReleaseIdentity({
          applicationRoot,
          environment,
          clientVersion,
        })))();
        output.log(JSON.stringify(identity));
        return 0;
      } catch (error) {
        output.error(`connector: ${textOf(error)}`);
        return 1;
      }
    }
    let config: ResolvedConnectorConfig;
    try {
      config = await resolveConnectorConfig(parsed, { environment });
    } catch (error) {
      output.error(`connector: ${error instanceof ConnectorConfigError ? error.message : textOf(error)}`);
      return 2;
    }
    return runConnector(config);
  }

  async function runConnector(config: ResolvedConnectorConfig): Promise<number> {
    const createWiring = dependencies.createWiring ?? createCloudWiring;
    let wiring: CloudWiring;
    try {
      wiring = createWiring({
        baseUrl: config.hubBaseUrl,
        clientVersion,
        ...(config.credentialsPath ? { credentialsPath: config.credentialsPath } : {}),
      });
    } catch (error) {
      output.error(`connector: ${textOf(error)}`);
      return 2;
    }

    let signalDuringStartup: NodeJS.Signals | null = null;
    let notifyStartupSignal: (() => void) | null = null;
    const startupStopped = new Promise<typeof STARTUP_STOPPED>((resolve) => {
      notifyStartupSignal = () => resolve(STARTUP_STOPPED);
    });
    const detachSignals: (() => void) | null = (dependencies.onSignals ?? defaultSignals)((signal) => {
      signalDuringStartup = signal;
      notifyStartupSignal?.();
    });
    const abortStartup = (): number => {
      detachSignals?.();
      return 0;
    };
    async function raceStartup<T>(promise: Promise<T>): Promise<T | typeof STARTUP_STOPPED> {
      const value = await Promise.race([promise, startupStopped]);
      if (value === STARTUP_STOPPED) promise.catch(() => undefined);
      return value;
    }

    let stored: StoredConnectorCredentials;
    try {
      const existing = await raceStartup(wiring.store.load());
      if (existing === STARTUP_STOPPED) return abortStartup();
      if (existing) {
        output.log('connector: using existing credentials');
        stored = existing;
      } else {
        const flow = wiring.startDeviceFlow(
          {
            ...(config.instanceName ? { instanceName: config.instanceName } : {}),
            ...(config.machineId ? { machineId: config.machineId } : {}),
          },
          {
            onAuthorization: (authorization) => {
              output.log(`DEVICE_AUTHORIZATION: ${JSON.stringify({
                userCode: authorization.userCode,
                verificationUri: authorization.verificationUri,
                verificationUriComplete: authorization.verificationUriComplete ?? authorization.verificationUri,
                intervalSeconds: authorization.interval,
                expiresInSeconds: authorization.expiresIn,
              })}`);
            },
            onStatus: (status, retryAfterSeconds) => {
              output.log(`connector: authorization ${status} (retry in ${retryAfterSeconds}s)`);
            },
            ...(dependencies.sleep ? { sleep: dependencies.sleep } : {}),
          },
        );
        const completed = await raceStartup(flow);
        if (completed === STARTUP_STOPPED) return abortStartup();
        stored = completed;
      }
    } catch (error) {
      detachSignals?.();
      output.error(`connector: ${error instanceof DeviceFlowError ? describeDeviceFlowError(error) : textOf(error)}`);
      return 1;
    }
    if (signalDuringStartup) return abortStartup();

    const secrets = [stored.tunnelToken, stored.instanceSecret];
    const redact = (text: string): string => redactHeartbeatSecrets(text, secrets);
    let binary: ResolvedCloudflaredBinary;
    try {
      binary = (dependencies.resolveBinary ?? defaultResolveBinary)(config);
    } catch (error) {
      detachSignals?.();
      output.error(`connector: ${redact(textOf(error))}`);
      return 1;
    }

    // Hand the signal registration to the session; it registers its own
    // synchronously before this function yields, so no signal falls between.
    detachSignals?.();
    return runConnectorSession({ dependencies, wiring, stored, binary, clientVersion });
  }

  return { execute };
}
