/**
 * The Cloudpit runtime-default criterion (AC-452's judgement file).
 *
 * GOAL-053 left the Cloudpit pipeline DARK: the resolver, the settings fallback, the dual asset
 * roots and the scope alias table existed, but every runtime default still pointed at the legacy
 * layout. This file drives the flip — default `~/.cloudpit`, one-time settings migration, uploads
 * to the new asset root, both observation URI spellings, the new MCP server name, the two scope
 * vocabularies and the two service-worker cache prefixes — against temp homes and fakes, so it
 * never reads or writes the developer's real `~`.
 *
 * v3.0 retired the runtime fallbacks: `defaultRoot: 'legacy'`, the failed-migration fallback to
 * `~/.cloudcli`, the legacy settings read fallback and the `CLOUDCLI_*` environment spellings are
 * all gone. This batch also retires the identity contracts: the cloudcli deep link and observation
 * URI spelling, the two legacy MCP names, the `cloudcli:*` OAuth scope spelling and the
 * `claude-ui-*` service-worker cache family. The arms below assert the one-time migrations still
 * work and that the retired paths are ignored.
 *
 * Run directly:
 *   npx tsx --tsconfig server/tsconfig.json --test server/shared/tests/cloudpit-runtime-flip.test.ts
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

import ts from 'typescript';

import {
  type AccessTokensService,
  normalizeAccessTokenScopes,
} from '@/modules/oauth/index.js';
import {
  buildAuthorizationServerMetadata,
  createMcpAuthMiddleware,
  readMcpPrincipal,
} from '@/modules/mcp-gateway/index.js';
import {
  MCP_SERVER_NAME,
  mcpServerNamesToRemove,
} from '@/modules/browser-use/index.js';
import { findStoredAttachmentAsset } from '@/modules/assets/index.js';
import {
  formatArchitectureUri,
  formatSessionUri,
  parseObservationUri,
} from '@/modules/observation/index.js';
import {
  loadServerSettings,
  readCockpitSessionStartBoot,
  resolveServerSettingsFileTarget,
} from '@/modules/settings/index.js';
import { createBrandEnvReader } from '@/shared/brand.js';
import { resolveDataRoots } from '@/shared/data-root.js';
import { collectServerSources } from '@/shared/import-graph.js';
import { getImageAssetsReadDirs, getImageAssetsWriteDir } from '@/shared/image-attachments.js';
import {
  ACCEPTED_ACCESS_TOKEN_SCOPES,
  ACCESS_TOKEN_SCOPES,
  CLOUDPIT_ACCESS_TOKEN_SCOPES,
} from '@/shared/mcp-contract/index.js';
import { defaultServerSettingsPath } from '@/shared/settings-file.js';

const APPLICATION_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

/** Reads one repository file for the static arms (protocol declarations, source shape). */
function readApplicationFile(relativePath: string): string {
  return readFileSync(path.join(APPLICATION_ROOT, relativePath), 'utf8');
}

/** A fresh HOME under the OS temp directory, so no arm can touch the real `~`. */
function temporaryHome(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * Emits `server/index.ts` the way the project's own `tsc` does.
 *
 * The options come from `server/tsconfig.json` itself (module/moduleResolution NodeNext,
 * target ES2022), so the module format and the import-elision rule are the production ones.
 * `noResolve` narrows the program to this one file: the criterion is about the transform
 * `tsc` applies to the entry, and resolving the whole server graph would duplicate the
 * suite's separate typecheck stage for no further evidence.
 *
 * `sourceText` is a parameter rather than read from disk so the false form can be emitted
 * from an in-memory rewrite of the same file.
 */
function emitServerEntry(sourceText: string): string {
  const tsconfigPath = path.join(APPLICATION_ROOT, 'server', 'tsconfig.json');
  const entryPath = path.join(APPLICATION_ROOT, 'server', 'index.ts');
  const configFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile);
  assert.equal(configFile.error, undefined, 'server/tsconfig.json must be readable');
  const converted = ts.convertCompilerOptionsFromJson(
    configFile.config.compilerOptions as Record<string, unknown>,
    path.dirname(tsconfigPath),
  );
  assert.equal(converted.errors.length, 0, 'server/tsconfig.json compilerOptions must convert');

  const options: ts.CompilerOptions = {
    ...converted.options,
    noResolve: true,
    noEmit: false,
    noEmitOnError: false,
    declaration: false,
    sourceMap: false,
  };
  const host = ts.createCompilerHost(options);
  const defaultGetSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile) =>
    path.resolve(fileName) === entryPath
      ? ts.createSourceFile(entryPath, sourceText, languageVersionOrOptions, true, ts.ScriptKind.TS)
      : defaultGetSourceFile(fileName, languageVersionOrOptions, onError, shouldCreateNewSourceFile);

  const program = ts.createProgram([entryPath], options, host);
  const entrySourceFile = program.getSourceFile(entryPath);
  assert.ok(entrySourceFile, 'the entry must be part of the emit program');
  let outputText = '';
  const emitResult = program.emit(entrySourceFile, (_fileName, text) => {
    outputText += text;
  });
  assert.equal(emitResult.emitSkipped, false, 'the entry emit must not be skipped');
  return outputText;
}

/** The first import/require line of emitted output, keeping the reading verbatim. */
function firstEmittedImportLine(outputText: string): string {
  return (
    outputText
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.startsWith('import ') || line.startsWith('require(')) ?? ''
  );
}

/** Reserves then releases an ephemeral port and returns the number to hand to the child. */
async function reserveFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/** Every live PID in a spawned process's subtree — `tsx` runs the entry in a child process. */
function processSubtree(rootPid: number): number[] {
  const seen = new Set<number>();
  const pending = [rootPid];
  while (pending.length > 0) {
    const pid = pending.pop();
    if (pid === undefined || seen.has(pid)) continue;
    seen.add(pid);
    try {
      for (const thread of readdirSync(`/proc/${pid}/task`)) {
        const children = readFileSync(`/proc/${pid}/task/${thread}/children`, 'utf8').trim();
        for (const child of children.split(/\s+/)) {
          const childPid = Number(child);
          if (childPid > 0) pending.push(childPid);
        }
      }
    } catch {
      // The process or its /proc entry is already gone; its subtree is too.
    }
  }
  return [...seen];
}

/** Absolute `auth.db` paths held open by any descriptor in the subtree (the real reading). */
function openDatabasePaths(rootPid: number): string[] {
  const paths = new Set<string>();
  for (const pid of processSubtree(rootPid)) {
    let descriptors: string[] = [];
    try {
      descriptors = readdirSync(`/proc/${pid}/fd`);
    } catch {
      continue;
    }
    for (const descriptor of descriptors) {
      try {
        const target = readlinkSync(`/proc/${pid}/fd/${descriptor}`);
        if (target.endsWith('/auth.db')) paths.add(target);
      } catch {
        // The descriptor closed between readdir and readlink.
      }
    }
  }
  return [...paths];
}

/** One `GET /api/auth/status`; `null` while the listener is not answering yet. */
function fetchAuthStatus(
  port: number,
): Promise<{ needsSetup: boolean; isAuthenticated: boolean } | null> {
  return new Promise((resolve) => {
    const request = http.get(
      { host: '127.0.0.1', port, path: '/api/auth/status', timeout: 2_000 },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => {
          body += chunk;
        });
        response.on('end', () => {
          try {
            resolve(JSON.parse(body) as { needsSetup: boolean; isAuthenticated: boolean });
          } catch {
            resolve(null);
          }
        });
      },
    );
    request.on('error', () => resolve(null));
    request.on('timeout', () => {
      request.destroy();
      resolve(null);
    });
  });
}

test('AC2/AC11 (v3.0): the Cloudpit default root migrates a legacy layout; no legacy mode is selectable', () => {
  const homeDir = temporaryHome('cloudpit-runtime-root-');
  try {
    const legacyRoot = path.join(homeDir, '.cloudcli');
    mkdirSync(path.join(legacyRoot, 'voice-data'), { recursive: true });
    writeFileSync(path.join(legacyRoot, 'auth.db'), 'legacy-database');
    writeFileSync(path.join(legacyRoot, 'cockpit-card-feedback.json'), '{"kept":true}\n');

    const plan = resolveDataRoots({
      env: {},
      homeDir,
      version: 'criterion',
      // The smallest real snapshot seam: the criterion does not need SQLite to prove the
      // destination and the marker order.
      backupDatabase: (sourcePath, targetPath) => copyFileSync(sourcePath, targetPath),
    });

    assert.equal(plan.activeRoot, path.join(homeDir, '.cloudpit'));
    assert.equal(plan.reason, 'default-migrated');
    assert.equal(plan.migrated, true);
    assert.equal(plan.authDatabasePath, path.join(homeDir, '.cloudpit', 'auth.db'));
    assert.equal(plan.settingsPath, path.join(homeDir, '.config', 'cloudpit', 'server.settings.json'));
    assert.equal(existsSync(plan.authDatabasePath), true, 'the migrated database must exist');
    assert.equal(
      existsSync(path.join(homeDir, '.cloudpit', 'cockpit-card-feedback.json')),
      true,
      'a migrated data entry must exist',
    );
    assert.equal(
      existsSync(path.join(homeDir, '.cloudpit', '.migrated-from-cloudcli')),
      true,
      'the marker is written after every copy succeeded',
    );
    // The legacy root is only ever READ.
    assert.equal(readFileSync(path.join(legacyRoot, 'auth.db'), 'utf8'), 'legacy-database');

    // AC11's negative control: the retired `defaultRoot: 'legacy'` option no longer moves the
    // default back to the old root — it is not part of the resolver's public shape, so a caller
    // that still passes it keeps the Cloudpit root.
    const ignoredMode = resolveDataRoots({
      defaultRoot: 'legacy',
      env: {},
      homeDir,
    } as unknown as Parameters<typeof resolveDataRoots>[0]);
    assert.equal(ignoredMode.activeRoot, path.join(homeDir, '.cloudpit'));
    assert.equal(ignoredMode.reason, 'default-already-migrated');
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
  }

  const failingHome = temporaryHome('cloudpit-runtime-root-failure-');
  try {
    const failingLegacyRoot = path.join(failingHome, '.cloudcli');
    mkdirSync(failingLegacyRoot, { recursive: true });
    writeFileSync(path.join(failingLegacyRoot, 'auth.db'), 'legacy-database');

    const failure = resolveDataRoots({
      env: {},
      homeDir: failingHome,
      backupDatabase: () => {
        throw new Error('SQLITE_BUSY');
      },
    });

    assert.equal(failure.activeRoot, path.join(failingHome, '.cloudpit'), 'no fallback to ~/.cloudcli');
    assert.equal(failure.reason, 'migration-failed');
    assert.equal(failure.migrated, false);
    assert.match(failure.migrationError ?? '', /SQLITE_BUSY/);
    assert.equal(
      existsSync(path.join(failingHome, '.cloudpit')),
      false,
      'a failed migration must leave no half-created Cloudpit root behind',
    );
  } finally {
    rmSync(failingHome, { recursive: true, force: true });
  }
});

test('AC3: the bootstrap and the CLI derive the default database from the resolver', () => {
  const loadEnvSource = readApplicationFile('server/load-env.ts');
  const cliModuleSource = readApplicationFile('server/modules/cli/cli.module.ts');
  const indexSource = readApplicationFile('server/index.ts');
  // The cockpit feedback file is assembled in the root's cockpit/liaison
  // composition step after the composition-root split.
  const cockpitSource = readApplicationFile('server/cockpit-liaison-wiring.ts');

  assert.ok(
    loadEnvSource.includes('resolveDataRoots()'),
    'load-env.ts must resolve the one Cloudpit default',
  );
  assert.ok(
    loadEnvSource.includes('process.env.DATABASE_PATH = DATA_ROOTS.authDatabasePath'),
    'load-env.ts must install the resolved database path',
  );
  assert.ok(
    !loadEnvSource.includes("'.cloudcli', 'auth.db'"),
    'load-env.ts must not carry the legacy database default',
  );

  assert.ok(
    cliModuleSource.includes('resolveDataRoots({ homeDir: homeDirectory })'),
    'cli.module.ts must derive its default database path from the resolver',
  );
  assert.ok(
    !cliModuleSource.includes("'.cloudcli', 'auth.db'"),
    'cli.module.ts must not carry the legacy database default',
  );

  const firstImport = indexSource.split('\n').find((line) => line.startsWith('import ')) ?? '';
  // The bootstrap must be a BARE side-effect import. A named import whose binding is unused is
  // removed by tsc's import elision, and the database path is then resolved before `.env` /
  // the data-root resolver runs (the 2026-12-13 boot opened the legacy `dist-server` database).
  assert.equal(
    firstImport.trim(),
    "import './load-env.js';",
    `server/index.ts must evaluate the bootstrap first as a non-elidable side-effect import: ${firstImport}`,
  );
  assert.ok(
    cockpitSource.includes('cockpitCardFeedbackPath'),
    'the cockpit wiring must receive the bootstrap-resolved feedback path as an explicit input',
  );
  assert.ok(
    !cockpitSource.includes('load-env'),
    'the cockpit wiring must not import the bootstrap module (that would evaluate it transitively)',
  );
  assert.ok(
    readApplicationFile('server/main.ts').includes(
      'cockpitCardFeedbackPath: bootstrap.cockpitCardFeedbackPath',
    ),
    'the composition root must hand the boot resolution down to the cockpit wiring',
  );
  assert.ok(
    !cockpitSource.includes("path.join(os.homedir(), '.cloudcli', 'cockpit-card-feedback.json')"),
    'the composition root must not carry the legacy cockpit feedback default',
  );
});

test('AC (bootstrap import elision): the emitted entry preserves the load-env side effect first', () => {
  const source = readApplicationFile('server/index.ts');

  const fixedEmit = emitServerEntry(source);
  const fixedFirstImport = firstEmittedImportLine(fixedEmit);
  console.log('[emit] server/index.ts first import:', fixedFirstImport);
  assert.equal(
    fixedFirstImport,
    "import './load-env.js';",
    `the emit must evaluate ./load-env.js before every other import: ${fixedFirstImport}`,
  );

  // False form: the exact pre-fix named import whose binding is unused. Import elision must
  // drop the STATIC bootstrap import — if it does not, the positive arm above is not
  // measuring the mechanism at all. The dynamic imports in the body stay in the emit (the
  // mutation is about the static side effect, which is the entry's ordering guarantee).
  const falseFormSource = source.replace(
    "import './load-env.js';",
    "import { DATA_ROOTS } from './load-env.js';",
  );
  assert.notEqual(falseFormSource, source, 'the false-form rewrite must change the entry source');
  const falseFormEmit = emitServerEntry(falseFormSource);
  const falseFormFirstImport = firstEmittedImportLine(falseFormEmit);
  console.log('[emit] elidable named import, first import:', JSON.stringify(falseFormFirstImport));
  console.log('[emit] elidable named import, bytes:', JSON.stringify(falseFormEmit.slice(0, 160)));
  assert.equal(
    falseFormFirstImport,
    '',
    `an unused named import must be elided from the emit's static imports: ${falseFormFirstImport}`,
  );
  // The body's dynamic imports are still emitted, so the "no first import" reading is the
  // elided static side effect rather than an empty program.
  assert.ok(
    falseFormEmit.includes("./shared/ports/server-bootstrap.port.js"),
    'the dynamic imports must survive the emit, so the reading isolates the static bootstrap',
  );
});

test('AC4/AC11 (v3.0): the legacy settings file is copied once, then only the Cloudpit file is read', () => {
  const homeDir = temporaryHome('cloudpit-runtime-settings-');
  try {
    const newDefault = path.join(homeDir, '.config', 'cloudpit', 'server.settings.json');
    const legacyDefault = path.join(homeDir, '.config', 'claudecodeui', 'server.settings.json');
    assert.equal(defaultServerSettingsPath(homeDir), newDefault);

    mkdirSync(path.dirname(legacyDefault), { recursive: true });
    writeFileSync(
      legacyDefault,
      `${JSON.stringify({ cockpit: { sessionStart: { model: 'legacy-model', effort: 'high' } } }, null, 2)}\n`,
    );
    assert.equal(existsSync(newDefault), false, 'the Cloudpit file does not exist before the first boot');

    // The first boot copies the legacy file to the Cloudpit path and reads the new one.
    const settings = loadServerSettings({ homeDir, env: {} });
    assert.equal(settings.cockpit.sessionStart.model, 'legacy-model');
    assert.equal(settings.cockpit.sessionStart.effort, 'high');
    assert.deepEqual(settings.problems, []);
    assert.equal(existsSync(newDefault), true, 'the first boot must create the Cloudpit settings file');
    assert.deepEqual(
      readFileSync(newDefault),
      readFileSync(legacyDefault),
      'the one-time migration copies the legacy document verbatim',
    );

    const boot = readCockpitSessionStartBoot();
    assert.ok(boot, 'the boot loader must record its reading');
    assert.equal(boot.path, newDefault, 'the effective values come from the Cloudpit file');
    assert.equal(boot.writePath, newDefault, 'a save lands in the same Cloudpit file');

    const target = resolveServerSettingsFileTarget({ homeDir, env: {} });
    assert.deepEqual(target, { path: newDefault, writePath: newDefault, explicit: false });

    // Editing the legacy file afterwards has no effect: only the Cloudpit file is read.
    writeFileSync(
      legacyDefault,
      `${JSON.stringify({ cockpit: { sessionStart: { model: 'edited-legacy', effort: 'low' } } })}\n`,
    );
    assert.equal(loadServerSettings({ homeDir, env: {} }).cockpit.sessionStart.model, 'legacy-model');

    // A save made after the copy is never clobbered by a later resolution (idempotent migration).
    const savedDocument = `${JSON.stringify({ cockpit: { sessionStart: { model: 'saved-cloudpit' } } }, null, 2)}\n`;
    writeFileSync(newDefault, savedDocument);
    resolveServerSettingsFileTarget({ homeDir, env: {} });
    assert.equal(readFileSync(newDefault, 'utf8'), savedDocument, 'the second run must not overwrite the user file');

    // Explicit overrides are unchanged: the named file is both read and written.
    const explicitPath = path.join(homeDir, 'operator', 'custom.settings.json');
    const byArgument = resolveServerSettingsFileTarget({ settingsPath: explicitPath, homeDir, env: {} });
    assert.deepEqual(byArgument, { path: explicitPath, writePath: explicitPath, explicit: true });
    const byEnvironment = resolveServerSettingsFileTarget({
      homeDir,
      env: { SERVER_SETTINGS_PATH: explicitPath },
    });
    assert.deepEqual(byEnvironment, { path: explicitPath, writePath: explicitPath, explicit: true });
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
  }
});

test('AC5/AC11: uploads write the Cloudpit root, the legacy root stays readable', async () => {
  const homeDir = temporaryHome('cloudpit-runtime-assets-');
  try {
    const legacyRoot = path.join(homeDir, '.cloudcli', 'assets');
    const newRoot = path.join(homeDir, '.cloudpit', 'assets');

    assert.equal(getImageAssetsWriteDir({ homeDir, env: {} }), newRoot);
    assert.deepEqual(getImageAssetsReadDirs({ homeDir, env: {} }), [newRoot, legacyRoot]);

    mkdirSync(legacyRoot, { recursive: true });
    const legacyAsset = path.join(legacyRoot, 'old-shot.png');
    writeFileSync(legacyAsset, 'legacy-bytes');

    const found = await findStoredAttachmentAsset('old-shot.png', {
      roots: getImageAssetsReadDirs({ homeDir, env: {} }),
    });
    assert.equal(found, legacyAsset, 'an attachment uploaded before the flip stays readable');

    // Negative control: remove the legacy file and the same lookup must fail, proving the
    // positive arm really read the legacy root.
    rmSync(legacyAsset);
    assert.equal(
      await findStoredAttachmentAsset('old-shot.png', {
        roots: getImageAssetsReadDirs({ homeDir, env: {} }),
      }),
      null,
    );
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
  }
});

test('AC6 (v3.0): cloudpit is the only deep link and the only observation URI spelling', () => {
  const packageJson = JSON.parse(readApplicationFile('package.json')) as {
    build: {
      protocols: Array<{ name: string; schemes: string[] }>;
      mac: { extendInfo: { CFBundleURLTypes: Array<{ CFBundleURLSchemes: string[] }> } };
    };
  };
  const protocolSchemes = packageJson.build.protocols.flatMap((entry) => entry.schemes);
  // The cloudcli scheme stays DECLARED for the third-party `cloudcli://auth/callback`; it is
  // no longer a deep link this build registers at runtime.
  assert.ok(protocolSchemes.includes('cloudcli'), 'the auth-callback scheme must stay declared');
  assert.ok(protocolSchemes.includes('cloudpit'), 'the Cloudpit scheme must be declared');
  const macSchemes = packageJson.build.mac.extendInfo.CFBundleURLTypes.flatMap(
    (entry) => entry.CFBundleURLSchemes,
  );
  assert.ok(macSchemes.includes('cloudcli') && macSchemes.includes('cloudpit'));

  const electronSource = readApplicationFile('electron/main.js');
  // 3.0 registers exactly one deep-link scheme; the callback protocol is parsed separately.
  assert.match(electronSource, /const DEEP_LINK_SCHEMES = \['cloudpit'\];/);
  assert.match(electronSource, /const CALLBACK_PROTOCOL = 'cloudcli';/);
  const registerSource = electronSource.slice(
    electronSource.indexOf('function registerProtocolHandler'),
  );
  assert.ok(registerSource.includes('for (const scheme of DEEP_LINK_SCHEMES)'));
  assert.ok(registerSource.includes('app.setAsDefaultProtocolClient(scheme'));

  // 3.0 owns one observation spelling. The canonical one still parses; the retired 2.x read
  // spelling is a null, not a normalization.
  const cloudpitParsed = parseObservationUri('cloudpit://session/x');
  assert.ok(cloudpitParsed);
  assert.equal(cloudpitParsed.uri, 'cloudpit://session/x');
  assert.equal(cloudpitParsed.scheme, 'cloudpit');
  assert.equal(parseObservationUri('cloudcli://session/x'), null, 'the 2.x session spelling is retired');
  assert.equal(
    parseObservationUri('cloudcli://architecture/project-1'),
    null,
    'the 2.x architecture spelling is retired',
  );
  assert.equal(formatSessionUri('x'), 'cloudpit://session/x');
  assert.equal(formatArchitectureUri('project-1'), 'cloudpit://architecture/project-1');

  // The grammar has ONE home — the repo-root `shared/` tree both compilers compile — and the
  // two former copies are pure re-export shims onto it (the fix for archguard's duplicate-code
  // finding `dup-parse-observation-uri`). A shim that restates the accepted-scheme line is a
  // second implementation, so the grammar line may exist in the shared module and nowhere else.
  const grammarSource = readApplicationFile('shared/observation/observationUri.ts');
  assert.ok(
    grammarSource.includes('const CLOUDPIT_URI = new RegExp('),
    'the one observation URI grammar must live in the shared tree',
  );
  for (const shim of [
    'server/modules/observation/core/observation-uri.ts',
    'src/modules/cockpit-contract/observationUri.ts',
  ]) {
    const source = readApplicationFile(shim);
    assert.ok(
      source.includes("from '@shared/observation/observationUri"),
      `${shim} must re-export the shared observation URI grammar`,
    );
    assert.equal(
      source.includes('const CLOUDPIT_URI = new RegExp('),
      false,
      `${shim} must not restate the grammar: the shared module is the one implementation`,
    );
  }

  const storeSource = readApplicationFile('server/modules/observation/core/observation-store.ts');
  assert.ok(storeSource.includes('cloudpit://session/<id>'), 'the INVALID_URI message names the grammar');
  assert.equal(
    storeSource.includes('cloudcli://session/<id>'),
    false,
    'the INVALID_URI message no longer offers the retired spelling',
  );
});

test('AC6b (v3.0): the R14 itemRef formatters keep the legacy spelling, outside the observation grammar', () => {
  // R14 is an item-addressing contract persisted on messages/cards, NOT the observation URI
  // grammar retired above. A blanket `cloudcli://` deletion must not reach these two files.
  const briefFormatter = readApplicationFile('server/modules/cockpit/brief/cockpit-brief-result.ts');
  assert.ok(
    briefFormatter.includes('`cloudcli://session/${input.sessionId}`'),
    'the brief itemRef formatter must keep writing cloudcli://session/<id>',
  );
  const replyFormatter = readApplicationFile(
    'src/modules/chat-transcript/utils/transcript/selection/replyItems.ts',
  );
  assert.ok(
    replyFormatter.includes('`cloudcli://session/${address.sessionId}/msg/${address.messageId}#item-${address.ordinal}`'),
    'the reply-item formatter must keep writing cloudcli://session/<id>/msg/<messageId>#item-<n>',
  );
  // The retired observation grammar rejects the same prefix: the two contracts stay separate.
  assert.equal(parseObservationUri('cloudcli://session/x'), null);
});

test('AC7 (v3.0): MCP registers and cleans exactly the Cloudpit name', () => {
  assert.equal(MCP_SERVER_NAME, 'cloudpit-browser');
  assert.deepEqual(mcpServerNamesToRemove(), ['cloudpit-browser']);

  // Negative control: neither a third-party name nor a retired spelling is a cleanup target.
  assert.equal(mcpServerNamesToRemove().includes('experimental-browser'), false);
  assert.equal(mcpServerNamesToRemove().includes('cloudcli-browser'), false);
  assert.equal(mcpServerNamesToRemove().includes('cloudcli-browser-use'), false);

  const entrySource = readApplicationFile('server/modules/cli/browser-use-mcp.ts');
  assert.match(
    entrySource,
    /serverInfo:\s*\{\s*name:\s*'cloudpit-browser'/,
    'the MCP initialize reply must identify as cloudpit-browser',
  );
});

/** Builds the fake token service `/mcp` consumes, with one fixed scope list. */
function fakeTokensService(scopes: string[]): AccessTokensService {
  return {
    issueToken: () => ({ ok: false, reason: 'invalid_scope' }),
    verifyToken: () => ({
      ok: true,
      userId: 1,
      tokenId: 2,
      scopes,
      expiresAt: '2099-01-01T00:00:00.000Z',
    }),
    revokeToken: () => true,
  };
}

/** Drives one `ccp_` request through the real middleware and returns the principal it attached. */
function principalForScopes(scopes: string[]) {
  const middleware = createMcpAuthMiddleware(fakeTokensService(scopes));
  const response = { locals: {} } as unknown as Parameters<typeof readMcpPrincipal>[0];
  const request = {
    headers: { authorization: 'Bearer ccp_criterion' },
  } as unknown as Parameters<typeof middleware>[0];
  let nextCalled = false;
  middleware(request, response, () => {
    nextCalled = true;
  });
  assert.equal(nextCalled, true, 'a valid token must reach the transport');
  return readMcpPrincipal(response);
}

test('AC8 (v3.0): the advertised and accepted vocabulary is the eight Cloudpit scopes only', () => {
  const metadata = buildAuthorizationServerMetadata({
    baseUrl: 'https://cloudpit.example.test',
    dcrMode: 'off',
  });
  assert.equal(CLOUDPIT_ACCESS_TOKEN_SCOPES.length, 8);
  assert.equal(ACCESS_TOKEN_SCOPES.length, 8, 'the canonical table keeps its eight names');
  assert.deepEqual(
    [...metadata.scopes_supported],
    [...CLOUDPIT_ACCESS_TOKEN_SCOPES],
    'AS metadata advertises the wire vocabulary, once',
  );
  assert.equal(metadata.scopes_supported.length, 8);
  for (const scope of metadata.scopes_supported) {
    assert.ok(scope.startsWith('cloudpit:'), `AS metadata must advertise a cloudpit scope (saw ${scope})`);
  }

  // ACCEPTED is the one wire spelling: the canonical names are internal, never a request.
  assert.deepEqual([...ACCEPTED_ACCESS_TOKEN_SCOPES], [...CLOUDPIT_ACCESS_TOKEN_SCOPES]);
  assert.equal(ACCEPTED_ACCESS_TOKEN_SCOPES.includes('cloudcli:read'), false);

  // New spelling issues; the retired 2.x spelling is refused at the boundary.
  assert.deepEqual(normalizeAccessTokenScopes(['cloudpit:read']), { ok: true, scopes: ['cloudpit:read'] });
  assert.deepEqual(normalizeAccessTokenScopes(['cloudcli:read']), { ok: false });
  assert.deepEqual(
    normalizeAccessTokenScopes(['cloudcli:read', 'cloudcli:session:send']),
    { ok: false },
    'a request naming any retired spelling is refused',
  );
  assert.deepEqual(normalizeAccessTokenScopes(['cloudpit:read', 'cloudpit:session:send']), {
    ok: true,
    scopes: ['cloudpit:read', 'cloudpit:session:send'],
  });
  assert.deepEqual(normalizeAccessTokenScopes(['cloudcli:admin']), { ok: false });
  assert.deepEqual(normalizeAccessTokenScopes(['cloudpit:unknown']), { ok: false });

  // A token minted with the new spelling is judged by the canonical `requiredScopes` literals.
  const cloudpitMinted = normalizeAccessTokenScopes(['cloudpit:read', 'cloudpit:session:send']);
  assert.deepEqual(cloudpitMinted, { ok: true, scopes: ['cloudpit:read', 'cloudpit:session:send'] });
  const cloudpitPrincipal = principalForScopes(cloudpitMinted.ok ? cloudpitMinted.scopes : []);
  assert.ok(cloudpitPrincipal);
  assert.deepEqual(cloudpitPrincipal.scopes, ['cloudcli:read', 'cloudcli:session:send']);
  assert.ok(cloudpitPrincipal.scopes.includes('cloudcli:read'));

  // The old-token arm: a token row minted before 3.0 still carries the canonical spelling and
  // still authenticates and satisfies the required scope (no forced invalidation).
  const legacyPrincipal = principalForScopes(['cloudcli:read']);
  assert.ok(legacyPrincipal);
  assert.ok(legacyPrincipal.scopes.includes('cloudcli:read'));
});

test('AC9 (v3.0): activation deletes only the cloudpit- family and keeps unrelated caches', async () => {
  const cacheNames = [
    'cloudpit-v1',
    'cloudpit-old',
    'claude-ui-v3',
    'claude-ui-legacy',
    'voice-client-asr-model-v1',
    'other',
  ];
  const deleted: string[] = [];
  const listeners = new Map<string, (event: { waitUntil(promise: Promise<unknown>): void }) => void>();
  let claimed = false;

  const context = createContext({
    caches: {
      keys: () => Promise.resolve([...cacheNames]),
      delete: (name: string) => {
        deleted.push(name);
        return Promise.resolve(true);
      },
    },
    self: {
      addEventListener: (
        type: string,
        listener: (event: { waitUntil(promise: Promise<unknown>): void }) => void,
      ) => {
        listeners.set(type, listener);
      },
      clients: {
        claim: () => {
          claimed = true;
          return Promise.resolve();
        },
      },
    },
    console,
  });
  runInContext(readApplicationFile('public/sw.js'), context, { filename: 'public/sw.js' });

  const activate = listeners.get('activate');
  assert.ok(activate, 'the worker must register an activate listener');
  let pending: Promise<unknown> = Promise.resolve();
  activate({ waitUntil: (promise) => { pending = promise; } });
  await pending;

  assert.deepEqual([...deleted].sort(), ['cloudpit-old'], 'only this worker\'s own prefix is purged');
  assert.equal(deleted.includes('cloudpit-v1'), false, 'the current cache is never deleted');
  assert.equal(deleted.includes('claude-ui-v3'), false, 'the retired 1.x family is no longer cleaned');
  assert.equal(deleted.includes('claude-ui-legacy'), false);
  assert.equal(deleted.includes('voice-client-asr-model-v1'), false);
  assert.equal(deleted.includes('other'), false);
  assert.equal(claimed, true);
});

test('AC10/AC11 (v3.0): CLOUDPIT_* is the only environment spelling read', () => {
  // New name only: the reading names the canonical key.
  const newOnly = createBrandEnvReader({
    env: { CLOUDPIT_HOME: '/new/home' },
  }).read('HOME');
  assert.deepEqual(newOnly, { value: '/new/home', source: 'new', key: 'CLOUDPIT_HOME' });

  // Both set: the Cloudpit spelling wins and the legacy one is not read.
  const both = createBrandEnvReader({
    env: { CLOUDPIT_HOME: '/new/home', CLOUDCLI_HOME: '/legacy/home' },
  }).read('HOME');
  assert.deepEqual(both, { value: '/new/home', source: 'new', key: 'CLOUDPIT_HOME' });

  // Legacy name only: no fallback any more — the read is absent (the shipped default applies).
  assert.deepEqual(
    createBrandEnvReader({ env: { CLOUDCLI_HOME: '/legacy/home' } }).read('HOME'),
    { value: undefined, source: 'absent', key: 'CLOUDPIT_HOME' },
  );

  // Absent: the reading still names the canonical key the operator should set.
  assert.deepEqual(createBrandEnvReader({ env: {} }).read('HOME'), {
    value: undefined,
    source: 'absent',
    key: 'CLOUDPIT_HOME',
  });

  // The production resolver reads the same one spelling: CLOUDPIT_HOME wins, and a
  // CLOUDCLI_HOME-only environment selects the default `~/.cloudpit` root instead.
  const homeDir = temporaryHome('cloudpit-runtime-env-');
  try {
    const newRoot = path.join(homeDir, 'explicit-new');
    const legacyRoot = path.join(homeDir, 'explicit-legacy');
    assert.equal(
      resolveDataRoots({
        env: { CLOUDPIT_HOME: newRoot, CLOUDCLI_HOME: legacyRoot },
        homeDir,
      }).activeRoot,
      newRoot,
      'CLOUDPIT_HOME must win over CLOUDCLI_HOME',
    );
    assert.equal(
      resolveDataRoots({ env: { CLOUDCLI_HOME: legacyRoot }, homeDir }).activeRoot,
      path.join(homeDir, '.cloudpit'),
      'CLOUDCLI_HOME must no longer select a root',
    );
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
  }
});

test('AC10/AC11: IPC, contextBridge, BroadcastChannel and the semantic surface carry the Cloudpit names', () => {
  const mainSource = readApplicationFile('electron/main.js');
  const preloadSource = readApplicationFile('electron/preload.cjs');
  const windowSource = readApplicationFile('electron/desktopWindow.js');
  const launcherSource = readApplicationFile('electron/launcher/launcher.js');

  // Negative arm first: no live channel may still use the legacy prefix.
  for (const [file, source] of [
    ['electron/main.js', mainSource],
    ['electron/preload.cjs', preloadSource],
    ['electron/desktopWindow.js', windowSource],
  ] as const) {
    assert.equal(
      source.includes('cloudcli-desktop:'),
      false,
      `${file} must not carry the legacy IPC channel prefix`,
    );
  }

  // Positive arm: every registered, sent and invoked channel is a Cloudpit channel.
  const registeredChannels = [...mainSource.matchAll(/ipcMain\.handle\('([^']+)'/g)].map((match) => match[1]);
  assert.ok(registeredChannels.length >= 20, `expected the IPC surface to be present, got ${registeredChannels.length}`);
  for (const channel of registeredChannels) {
    assert.match(channel, /^cloudpit-desktop:/, `registered channel ${channel} must use the new prefix`);
  }
  const sentChannels = [...windowSource.matchAll(/\.send\('([^']+)'/g)].map((match) => match[1]);
  assert.ok(sentChannels.length > 0, 'desktopWindow.js must push state to the renderer');
  for (const channel of sentChannels) {
    assert.match(channel, /^cloudpit-desktop:/, `pushed channel ${channel} must use the new prefix`);
  }
  const invokedChannels = [...preloadSource.matchAll(/invoke\('([^']+)'/g)].map((match) => match[1]);
  assert.ok(invokedChannels.length >= 20, `expected the preload bridge to be present, got ${invokedChannels.length}`);
  for (const channel of invokedChannels) {
    assert.ok(registeredChannels.includes(channel), `preload invoke ${channel} must have a registered handler`);
    assert.match(channel, /^cloudpit-desktop:/);
  }

  // contextBridge exposure names and every live consumer.
  assert.match(preloadSource, /exposeInMainWorld\('cloudpitDesktopNotifications'/);
  assert.match(preloadSource, /exposeInMainWorld\('cloudpitDesktop'/);
  assert.equal(preloadSource.includes('cloudcliDesktop'), false, 'the preload must not expose the legacy bridge names');
  assert.ok(launcherSource.includes('window.cloudpitDesktop'), 'the launcher must read the new bridge name');
  for (const file of ['src/modules/settings/Settings.tsx', 'src/modules/settings/hooks/useWebPush.ts']) {
    const source = readApplicationFile(file);
    assert.ok(source.includes('cloudpitDesktopNotifications'), `${file} must read the new bridge name`);
    assert.equal(source.includes('cloudcliDesktop'), false, `${file} must not read the legacy bridge name`);
  }

  // The architecture BroadcastChannel.
  const bridgeSource = readApplicationFile('src/modules/architecture/render/architectureChatBridge.ts');
  assert.match(bridgeSource, /ARCHITECTURE_CHAT_CHANNEL = 'cloudpit-architecture'/);
  assert.equal(bridgeSource.includes('cloudcli-architecture'), false, 'the channel name must not stay legacy');

  // The dev-only semantic surface, and every live reader/writer of it.
  const surfaceSource = readApplicationFile('src/modules/ui-scenario/scenarioSurface.ts');
  assert.ok(surfaceSource.includes('__cloudpitScenario'), 'scenarioSurface.ts must install the new surface name');
  assert.equal(surfaceSource.includes('__cloudcliScenario'), false);
  for (const file of ['src/main.tsx', 'src/modules/ui-scenario/index.ts', 'scripts/ui-scenario.mjs']) {
    const source = readApplicationFile(file);
    assert.ok(source.includes('__cloudpitScenario'), `${file} must reference the new semantic surface`);
    assert.equal(source.includes('__cloudcliScenario'), false, `${file} must not reference the legacy surface`);
  }
});

test('AC (runtime): a fresh HOME boots the entry against <HOME>/.cloudpit/auth.db', async () => {
  const homeDir = temporaryHome('cloudpit-entry-boot-');
  const port = await reserveFreePort();
  const tsxPath = path.join(APPLICATION_ROOT, 'node_modules', '.bin', 'tsx');
  assert.equal(existsSync(tsxPath), true, `the project tsx runner must be present at ${tsxPath}`);

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: homeDir,
    HOST: '127.0.0.1',
    SERVER_PORT: String(port),
    CLAUDE_SESSION_SCOPE_SWEEP: 'off',
  };
  // The criterion is the order the entry resolves the database in, so none of these may be
  // pre-set by the shell the suite was launched from.
  delete childEnv.DATABASE_PATH;
  delete childEnv.CLOUDPIT_HOME;
  delete childEnv.CLOUDCLI_HOME;
  delete childEnv.SERVER_SETTINGS_PATH;
  // Multi-user is the shipped shared-instance default (ADR-008), so an unset OR inherited
  // switch would boot this child into the shared-instance gate and it would exit before the
  // port binds. This criterion asserts the single-user onboarding state, so it clears the
  // inherited switch/secret and names the one-user escape hatch explicitly.
  delete childEnv.SHARED_INSTANCE;
  delete childEnv.SHARED_INSTANCE_SESSION_SECRET;
  Object.assign(childEnv, { SHARED_INSTANCE: '0' });

  const child = spawn(tsxPath, ['--tsconfig', 'server/tsconfig.json', 'server/index.ts'], {
    cwd: APPLICATION_ROOT,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  assert.ok(child.pid, 'the entry process must have started');

  try {
    // Boot measured at ~8 s on an idle host; a generous ceiling keeps a loaded suite from
    // turning the criterion into a flake. `null` means "listener not answering yet".
    const bootDeadline = Date.now() + 120_000;
    let status: { needsSetup: boolean; isAuthenticated: boolean } | null = null;
    while (Date.now() < bootDeadline) {
      if (child.exitCode !== null) break;
      status = await fetchAuthStatus(port);
      if (status !== null) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    assert.ok(
      status,
      `the entry must answer /api/auth/status; child exit=${child.exitCode}\n${output.slice(-4_000)}`,
    );
    assert.equal(
      status.needsSetup,
      true,
      'a fresh HOME holds no user, so the server must report needsSetup:true',
    );

    const expectedDatabase = path.join(homeDir, '.cloudpit', 'auth.db');
    assert.equal(existsSync(expectedDatabase), true, `the bootstrap must create ${expectedDatabase}`);

    // The reading that matters: the file the process ACTUALLY has open, not a path we assumed.
    const openedDatabases = openDatabasePaths(child.pid);
    console.log('[runtime] open auth.db descriptors:', openedDatabases);
    assert.ok(
      openedDatabases.includes(expectedDatabase),
      `the running server must hold ${expectedDatabase} open; saw ${JSON.stringify(openedDatabases)}`,
    );
    assert.ok(
      openedDatabases.every((databasePath) => databasePath === expectedDatabase),
      `the legacy dist-server database must not be open: ${JSON.stringify(openedDatabases)}`,
    );
  } finally {
    try {
      child.kill('SIGTERM');
    } catch {
      // Already gone.
    }
    // The entry's SIGTERM path waits for session hosts; give it a moment before the hard kill.
    const exitDeadline = Date.now() + 10_000;
    while (child.exitCode === null && Date.now() < exitDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (child.exitCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
        // Already gone.
      }
    }
    rmSync(homeDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// The explicit bootstrap phase (gap-server-bootstrap-phase-explicit)
// ---------------------------------------------------------------------------

/**
 * Runs one ESM probe in a fresh process that resolves the repository's `@/` aliases.
 *
 * `TSX_TSCONFIG_PATH` is used rather than tsx's `--tsconfig` flag: the CLI silently exits 0
 * without evaluating when `--tsconfig` is combined with `--eval` (measured on tsx 4.21).
 * The probe's HOME is the caller's temp directory and every ambient database selector is
 * removed, so the only path a probe can observe is the one the bootstrap resolves.
 */
async function runBootstrapProbe(
  homeDir: string,
  script: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const tsxPath = path.join(APPLICATION_ROOT, 'node_modules', '.bin', 'tsx');
  assert.equal(existsSync(tsxPath), true, `the project tsx runner must be present at ${tsxPath}`);

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: homeDir,
    TSX_TSCONFIG_PATH: 'server/tsconfig.json',
    CLAUDE_SESSION_SCOPE_SWEEP: 'off',
  };
  delete childEnv.DATABASE_PATH;
  delete childEnv.CLOUDPIT_HOME;
  delete childEnv.CLOUDCLI_HOME;
  delete childEnv.SERVER_SETTINGS_PATH;
  // The probe evaluates the composition root in a fresh HOME; the shared-instance gate would
  // resolve the multi-user default from an inherited or unset switch and fail before the root
  // is evaluated, so the inherited switch/secret are cleared and single-user is named.
  delete childEnv.SHARED_INSTANCE;
  delete childEnv.SHARED_INSTANCE_SESSION_SECRET;
  Object.assign(childEnv, { SHARED_INSTANCE: '0' });

  const child = spawn(tsxPath, ['--input-type=module', '--eval', script], {
    cwd: APPLICATION_ROOT,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const code = await new Promise<number>((resolve) => {
    const deadline = setTimeout(() => child.kill('SIGKILL'), 120_000);
    child.on('exit', (exitCode) => {
      clearTimeout(deadline);
      resolve(exitCode ?? 1);
    });
  });
  return { code, stdout, stderr };
}

const BOOTSTRAP_PORT_SPECIFIER = '@/shared/ports/server-bootstrap.port.js';
const LOAD_ENV_URL = pathToFileURL(path.join(APPLICATION_ROOT, 'server', 'load-env.ts')).href;
const MAIN_URL = pathToFileURL(path.join(APPLICATION_ROOT, 'server', 'main.ts')).href;

test('AC (explicit bootstrap): no ambient database path in the connection module; load-env is the only setter', () => {
  const coreSource = readApplicationFile('server/modules/database/core/index.ts');
  const coreHits = (coreSource.match(/process\.env\.DATABASE_PATH/g) ?? []).length;
  console.log('[static] database/core process.env.DATABASE_PATH count:', coreHits);
  assert.equal(coreHits, 0, 'the connection module must not read process.env.DATABASE_PATH');

  const mainSource = readApplicationFile('server/main.ts');
  const mainEnvHits = (mainSource.match(/process\.env/g) ?? []).length;
  console.log('[static] server/main.ts process.env count:', mainEnvHits);
  assert.equal(mainEnvHits, 0, 'the composition root must receive boot values through the bootstrap port');

  const setters = collectServerSources(path.join(APPLICATION_ROOT, 'server'))
    .filter((file) => /process\.env\.DATABASE_PATH\s*=/.test(file.text))
    .map((file) => file.path)
    .sort();
  console.log('[static] production DATABASE_PATH setters:', setters);
  assert.deepEqual(setters, ['load-env.ts'], 'load-env.ts must stay the only production file that sets DATABASE_PATH');

  const indexSource = readApplicationFile('server/index.ts');
  const indexLines = indexSource.split('\n').length - (indexSource.endsWith('\n') ? 1 : 0);
  const staticImports = indexSource.split('\n').filter((line) => line.startsWith('import '));
  console.log('[static] server/index.ts lines:', indexLines, 'static imports:', JSON.stringify(staticImports));
  assert.ok(indexLines <= 20, `server/index.ts is ${indexLines} lines; the stub must stay ≤20`);
  assert.deepEqual(staticImports, ["import './load-env.js';"], 'the stub must have exactly one static import: the bootstrap');
});

test('AC (runtime): evaluating the composition root against a fresh HOME resolves <HOME>/.cloudpit/auth.db', async () => {
  const homeDir = temporaryHome('cloudpit-main-boot-');
  const expectedDatabase = path.join(homeDir, '.cloudpit', 'auth.db');
  try {
    const script = `
const { readServerBootstrap } = await import(${JSON.stringify(BOOTSTRAP_PORT_SPECIFIER)});
const { installDatabasePath, getDatabasePath } = await import('@/modules/database/core/index.js');
const { initializeDatabase, userDb } = await import('@/modules/database/index.js');
await import(${JSON.stringify(LOAD_ENV_URL)}); // the entry's first import: the bootstrap
installDatabasePath(readServerBootstrap().databasePath);
await import(${JSON.stringify(MAIN_URL)}); // evaluate the composition root; do NOT call main()
await initializeDatabase();
console.log('BOOTSTRAP_DATABASE_PATH=' + getDatabasePath());
console.log('NEEDS_SETUP=' + String(!userDb.hasUsers()));
userDb.createUser('criterion-user', 'not-a-real-password-hash');
console.log('NEEDS_SETUP_AFTER_SEED=' + String(!userDb.hasUsers()));
process.exit(0);
`;
    const result = await runBootstrapProbe(homeDir, script);
    console.log('[runtime-main] exit=' + result.code + '\n' + result.stdout.trim());
    assert.equal(result.code, 0, `the probe must evaluate the composition root: ${result.stderr.slice(-2_000)}`);
    assert.match(
      result.stdout,
      new RegExp(`BOOTSTRAP_DATABASE_PATH=${expectedDatabase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
      `getDatabasePath() must read the temp HOME root, saw:\n${result.stdout}`,
    );
    assert.match(result.stdout, /NEEDS_SETUP=true/, 'a fresh HOME holds no user');
    assert.match(result.stdout, /NEEDS_SETUP_AFTER_SEED=false/, 'seeding one user makes needsSetup false');
    assert.equal(existsSync(expectedDatabase), true, `the composition root must open ${expectedDatabase}`);
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
  }
});

test('AC (mutations): deleting/naming the bootstrap import reds the emit; reordering reds at runtime', async () => {
  const source = readApplicationFile('server/index.ts');

  // Arm 1 — delete the bootstrap import: no static import survives. The reading is the emit.
  const deletedSource = source.replace("import './load-env.js';\n", '');
  assert.notEqual(deletedSource, source, 'the delete mutation must change the entry source');
  const deletedFirstImport = firstEmittedImportLine(emitServerEntry(deletedSource));
  console.log('[mutation/emit] delete bootstrap, first import:', JSON.stringify(deletedFirstImport));
  assert.equal(deletedFirstImport, '', 'deleting the bootstrap must leave no static import (red)');

  // Arm 2 — change the side-effect import to an unused named import: tsc elides it. The
  // runtime consequence is measured below (the elided bootstrap leaves the port empty).
  const namedSource = source.replace(
    "import './load-env.js';",
    "import { DATA_ROOTS } from './load-env.js';",
  );
  assert.notEqual(namedSource, source, 'the named-import mutation must change the entry source');
  const namedFirstImport = firstEmittedImportLine(emitServerEntry(namedSource));
  console.log('[mutation/emit] named import, first import:', JSON.stringify(namedFirstImport));
  assert.equal(namedFirstImport, '', 'the unused named import must be elided (red)');

  const homeDir = temporaryHome('cloudpit-mutations-');
  try {
    // Arm 2 runtime reading: with the bootstrap elided the port is empty, so the composition
    // root refuses to evaluate instead of silently opening the legacy database.
    const elided = await runBootstrapProbe(
      homeDir,
      `
const { readServerBootstrap } = await import(${JSON.stringify(BOOTSTRAP_PORT_SPECIFIER)});
try {
  console.log('BOOTSTRAP=' + JSON.stringify(readServerBootstrap()));
} catch (error) {
  console.log('BOOTSTRAP_ERROR=' + (error instanceof Error ? error.message : String(error)));
  process.exit(3);
}
`,
    );
    console.log('[mutation/runtime] elided bootstrap exit=' + elided.code + ' out=' + elided.stdout.trim());
    assert.equal(elided.code, 3, 'the elided bootstrap must fail closed at runtime');
    assert.match(elided.stdout, /BOOTSTRAP_ERROR=server bootstrap has not run/);

    // Arm 3 — evaluate the composition root BEFORE the bootstrap evaluates (the ordering
    // mutation). A temp DATABASE_PATH keeps the eager connection from touching the repository.
    const orderScript = `
process.env.DATABASE_PATH = ${JSON.stringify(path.join(homeDir, 'order-probe.db'))};
try {
  await import(${JSON.stringify(MAIN_URL)});
  console.log('ORDER_OK');
} catch (error) {
  console.log('ORDER_ERROR=' + (error instanceof Error ? error.message : String(error)));
  process.exit(3);
}
`;
    const reordered = await runBootstrapProbe(homeDir, orderScript);
    console.log('[mutation/runtime] reordered exit=' + reordered.code + ' out=' + reordered.stdout.trim());
    assert.equal(reordered.code, 3, 'evaluating the composition root before the bootstrap must red');
    assert.match(reordered.stdout, /ORDER_ERROR=server bootstrap has not run/);

    // Restore: the same order as the entry — bootstrap first — is green.
    const restored = await runBootstrapProbe(
      homeDir,
      `
const { readServerBootstrap } = await import(${JSON.stringify(BOOTSTRAP_PORT_SPECIFIER)});
await import(${JSON.stringify(LOAD_ENV_URL)});
const { installDatabasePath, getDatabasePath } = await import('@/modules/database/core/index.js');
installDatabasePath(readServerBootstrap().databasePath);
console.log('RESTORED_DATABASE_PATH=' + getDatabasePath());
process.exit(0);
`,
    );
    const expectedDatabase = path.join(homeDir, '.cloudpit', 'auth.db');
    console.log('[mutation/runtime] restored exit=' + restored.code + ' out=' + restored.stdout.trim());
    assert.equal(restored.code, 0, `the restored order must be green: ${restored.stderr.slice(-2_000)}`);
    assert.match(
      restored.stdout,
      new RegExp(`RESTORED_DATABASE_PATH=${expectedDatabase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
    );
  } finally {
    rmSync(homeDir, { recursive: true, force: true });
  }
});
