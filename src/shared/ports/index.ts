/**
 * The `shared/ports` domain entry point.
 *
 * PORTS ARE THE DEPENDENCY-INVERSION SEAM OF `shared/`. Every other `shared/*` domain may depend
 * on this package (and on pure types) without importing a feature module or a sibling domain: a
 * port owns the install/read pair, the composition root installs the behaviour, and the producer
 * reads it through a neutral accessor. That is the one direction the domain boundary permits
 * inward, which is why the package gets its own explicit entry point rather than being a directory
 * of files reached by whatever path a caller happens to remember.
 *
 * EXPLICIT NAMED RE-EXPORTS ONLY. A wildcard here would re-publish a whole file's surface and let
 * the ports domain grow silently; the list below is the package's published contract, and
 * `server/shared/tests/shared-domain-boundary.test.ts` asserts that no `shared/*` domain barrel
 * wildcard-re-exports another domain.
 */
export {
  installLogDrawerPort,
  isLogDrawerAvailable,
  openLogDrawer,
} from '@/shared/ports/log-drawer.port';
export type { LogDrawerOpenFilter, OpenLogDrawer } from '@/shared/ports/log-drawer.port';
