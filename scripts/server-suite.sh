#!/usr/bin/env bash
# server-suite.sh — the ONE entrypoint for the server test suite (`npm run test:server`).
#
# WHY THIS EXISTS. The server suite is reached two ways: `scripts/test.sh` (the fan-in harness)
# and `npm run test:server`. Both must measure the SAME environment, because the suite is written
# against the factory defaults, not against whatever shell or systemd-dropped service started the
# caller. `scripts/test.sh` has carried that isolation since 2026-10-26 (host env) and 2026-12-15
# (database); the npm entrypoint had neither, so on this host it ran with the LIVE server's
# environment and red on every run:
#
#   · host env leak   — the anchor inherits cloudpit-server.service's drop-ins
#                       (RESIDENT_RUN_IS_TURN=1, VOICE_CAPTURE=audio, VOICE_REALTIME_*,
#                       SENSEVOICE_*). Measured 2026-12-17: 5104 tests / 14 fail through the
#                       leaked entrypoint (5 voice-interrupt + 2 voice-queue legs timing out on
#                       the live resident flags, voice-sensevoice-real resolving an external
#                       corpus from SENSEVOICE_MODEL_DIR) vs 0 fail for the same tree through
#                       scripts/test.sh. Three files at the same concurrency read 16 pass / 6
#                       fail leaked against 22 / 0 scrubbed.
#   · live database   — DATABASE_PATH was /home/yale/.cloudpit/auth.db, the operator's running
#                       file. Every unpinned test file shared it: writes landed in real data and
#                       the suite contended with the live server. That is the class that turns a
#                       slow file into an external kill (node then reports the in-flight tests as
#                       `cancelled` with "Promise resolution is still pending…" — the recorded
#                       `fail 0 / cancelled 593` shape), and on a CLEAN host it is worse in a
#                       different way: unset DATABASE_PATH resolves the legacy path
#                       `<root>/database/auth.db`, which `getConnection()` creates as an
#                       app_config-only stub, so every file that reads `sessions` reds with
#                       SQLITE_ERROR. scripts/test.sh's observed red set for that is exactly the
#                       four files this was measured on 2026-12-15: claude-resident-dispatch-hook,
#                       provider-token-usage, session-creation-selection, chat-edit-preparation.
#
# WHAT. Apply the same two blocks scripts/test.sh applies, once, before the runner starts:
# scrub the named host switches and the two families, then provision ONE migrated, run-private
# database and export it as DATABASE_PATH. A test that wants its own file still sets it at the
# TOP of its own file (before its dynamic imports) — no coverage is lost.
#
# ⛔ The live server's drop-ins are correct for the server; this isolates the TEST RUNNER only.
# ⛔ The families are enumerated from the environment (compgen -e), not hard-coded to today's
#    members. scripts/test.sh's block is the source of truth; keep the two in step.
#
# The runner now sends the SAME server collection through scripts/test.sh's parallel server phase
# (`QUAY_TEST_STOP_AFTER=server`): full `find` collection, longest-first dispatch, the pool-red
# isolated re-run and the whole-run watchdog (600s default here), with the static/client/e2e
# phases skipped so `npm run test:server` keeps its historical server-only scope. Measured 2026-12-19: the old
# serial `tsx --test --test-concurrency=1` runner took 1,386-1,569s (23-26 min) on four consecutive
# final-acceptance runs, while the runner's green+complete rounds measure p50 232s / p95 349s and
# the last 50 complete rounds max 461s. The isolated re-run is what makes the parallel pool safe:
# the old hardcoded 16 without it produced the recorded `fail 0 / cancelled 593` shape, and the
# DB-heavy files (claude-resident-dispatch-hook, provider-token-usage,
# session-creation-selection, chat-edit-preparation) red under sibling contention. The serial
# path is retained behind QUAY_SERVER_SUITE_SERIAL=1 for diagnosis only.
# Named arguments replace the collection (so a caller can run a subset through this exact env); no
# arguments means the whole server suite.
#
# Env:
#   QUAY_SERVER_SUITE_PRINT_ENV=1  test seam: provision + scrub, then print the environment the
#                                  runner would see (plus the provisioned DB's `sessions` table
#                                  count) as one JSON line and exit 0. Used by
#                                  scripts/test-env-hygiene.test.mjs; it never runs the suite.
#   QUAY_SERVER_SUITE_SERIAL=1     run the old serial `tsx --test --test-concurrency=1` path
#                                  (diagnosis/fallback; measured 23-26 min on the full set).
#   QUAY_SERVER_SUITE_CONCURRENCY=<n>  parallel server lanes passed to test.sh (default 12;
#                                  test.sh still clamps it to the adaptive ceiling).
#   QUAY_SERVER_SUITE_MAX_RUNTIME_MS=<ms>  whole-run watchdog for the parallel path (default
#                                  600000 = 10 min, per the suite's >10-minute health rule).
set -u

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR" || { echo "server-suite: cannot cd to $ROOT_DIR" >&2; exit 2; }

# ── host env isolation (same set as scripts/test.sh) ──────────────────────────────────────────
unset RESIDENT_RUN_IS_TURN VOICE_CAPTURE DATABASE_PATH SHARED_INSTANCE
for _host_env_name in $(compgen -e | grep -E '^(VOICE_REALTIME_|SENSEVOICE_)'); do unset "$_host_env_name"; done
unset _host_env_name

# The server corpus is written against the single-user escape hatch (ADR-008 §1 flips the UNSET
# default to multi-user). Export it explicitly so the suite does not depend on which side of the
# flip the tree is on; a file that needs multi-user sets `SHARED_INSTANCE=1` at its own top,
# before its dynamic imports, exactly as the shared-instance criteria already do.
export SHARED_INSTANCE=0

# ── run-private TMPDIR (same rationale as scripts/test.sh's block) ───────────────────────────
# WHY: on this host the shared temp root carries a stray `.git` (owned by another uid) and other
# runs' scratch trees — the providers' skill locators walk UP from a fixture to the TOPMOST `.git`
# and then resolve a "repository root" that is not the fixture's, so files red for reasons that are
# not code (`skills.test.ts`, measured in scripts/test.sh's comment). scripts/test.sh gives itself
# a private TMPDIR under the first writable base whose ancestor chain has no `.git`; the npm
# entrypoint must run the same suite under the same shape. Dashes only in the name: Claude's SDK
# bucket name sanitises `/` to `-`, and a dot in the root makes the two disagree (test.sh's note).
pick_tmp_base() {
  local base probe parent clean
  for base in /var/tmp /dev/shm "${TMPDIR:-/tmp}"; do
    [ -d "$base" ] && [ -w "$base" ] || continue
    probe="$(cd "$base" 2>/dev/null && pwd -P)" || continue
    case "$probe/" in "${HOME:-/nonexistent}"/*) continue ;; esac
    clean=1
    while :; do
      if [ -e "$probe/.git" ]; then clean=0; break; fi
      parent="$(dirname "$probe")"
      [ "$parent" = "$probe" ] && break
      probe="$parent"
    done
    [ "$clean" = 1 ] && { printf '%s' "$base"; return 0; }
  done
  return 1
}
SUITE_TMP_ROOT=""
SUITE_TMP_BASE="$(pick_tmp_base)" || SUITE_TMP_BASE=""
if [ -n "$SUITE_TMP_BASE" ]; then
  SUITE_TMP_ROOT="$(mktemp -d "$SUITE_TMP_BASE/cloudpit-server-suite-tmp-XXXXXX")" || SUITE_TMP_ROOT=""
fi
if [ -n "$SUITE_TMP_ROOT" ]; then
  TMPDIR="$SUITE_TMP_ROOT"; export TMPDIR
  printf 'server-suite: TMPDIR isolated to %s (no .git marker in its ancestor chain)\n' "$SUITE_TMP_ROOT" >&2
fi

# ── suite database isolation: ONE migrated, run-private file ───────────────────────────────────
# Copied deliberately from scripts/test.sh (see its block for the full WHY). The schema is applied
# through the production entry point, so the fixture is the real migration result, not a
# hand-written one. Fail-open like test.sh: if provisioning fails, DATABASE_PATH stays unset and
# the run behaves as it did before this script (the legacy-stub reds, never a silent pass).
SUITE_DB_DIR="$(mktemp -d "${TMPDIR:-/tmp}/suite-database-XXXXXX")" \
  || { echo "server-suite: mkdtemp failed; running without a suite database" >&2; SUITE_DB_DIR=""; }
trap '[ -z "${SUITE_DB_DIR:-}" ] || rm -rf "$SUITE_DB_DIR"; [ -z "${SUITE_TMP_ROOT:-}" ] || rm -rf "$SUITE_TMP_ROOT"' EXIT
SUITE_DATABASE_PATH=""
if [ -n "$SUITE_DB_DIR" ]; then
  SUITE_DATABASE_PATH="$SUITE_DB_DIR/auth.db"
  if env TSX_TSCONFIG_PATH=server/tsconfig.json DATABASE_PATH="$SUITE_DATABASE_PATH" \
      node --import tsx -e "import('@/modules/database/index.js').then(async (m) => { await m.initializeDatabase(); m.closeConnection(); }).catch((error) => { console.error('suite database provisioning failed:', error); process.exit(1); })" 1>&2; then
    DATABASE_PATH="$SUITE_DATABASE_PATH"; export DATABASE_PATH
    printf 'server-suite: DATABASE_PATH isolated to %s (migrated suite-owned file)\n' "$DATABASE_PATH" >&2
  else
    echo "server-suite: suite database provisioning failed; leaving DATABASE_PATH unset (tests resolve the legacy path)" >&2
    unset DATABASE_PATH
  fi
fi

if [ "${QUAY_SERVER_SUITE_PRINT_ENV:-}" = "1" ]; then
  TSX_TSCONFIG_PATH=server/tsconfig.json DATABASE_PATH="${DATABASE_PATH:-}" node --import tsx -e "
    const out = { env: Object.keys(process.env), databasePath: process.env.DATABASE_PATH || null, sessionsTable: 0 };
    if (out.databasePath) {
      import('@/modules/database/index.js').then(async (m) => {
        const rows = m.getConnection().prepare(\"select name from sqlite_master where type='table' and name='sessions'\").all();
        out.sessionsTable = rows.length;
        m.closeConnection();
        process.stdout.write(JSON.stringify(out));
      }).catch((error) => { console.error(error); process.exit(1); });
    } else {
      process.stdout.write(JSON.stringify(out));
    }
  "
  exit $?
fi

# Named files replace the collection (so a caller can run a subset through this exact env, which is
# how the environment contract is checked); no arguments means the whole server suite.
SUITE_FILES=()
if [ "$#" -gt 0 ]; then
  SUITE_FILES=("$@")
fi

# Diagnosis/fallback: the old serial path. The parallel path below is the default because the same
# code tree measures 5-8 minutes there against 23-26 minutes here (see the header's measurements).
if [ "${QUAY_SERVER_SUITE_SERIAL:-0}" = "1" ]; then
  if [ ${#SUITE_FILES[@]} -eq 0 ]; then
    SUITE_FILES=("server/**/*.test.ts" "server/**/*.test.js")
  fi
  bash "$ROOT_DIR/scripts/with-memory-cap.sh" \
    tsx --tsconfig server/tsconfig.json \
    --import ./scripts/undici-blocked-ports-preload.mjs \
    --test --test-concurrency=1 "${SUITE_FILES[@]}"
  exit $?
fi

# The parallel server phase: test.sh owns the collection (longest-first), the pool-red isolated
# re-run, the memory-capped per-file processes and the whole-run watchdog. `server` keeps npm's
# historical scope (no static typecheck/lint, no client vitest, no e2e lane).
export QUAY_TEST_STOP_AFTER=server
export QUAY_SUITE_MAX_RUNTIME_MS="${QUAY_SERVER_SUITE_MAX_RUNTIME_MS:-600000}"
if [ ${#SUITE_FILES[@]} -gt 0 ]; then
  bash "$ROOT_DIR/scripts/test.sh" --test-concurrency="${QUAY_SERVER_SUITE_CONCURRENCY:-12}" "${SUITE_FILES[@]}"
else
  bash "$ROOT_DIR/scripts/test.sh" --test-concurrency="${QUAY_SERVER_SUITE_CONCURRENCY:-12}"
fi
exit $?
