/**
 * Specifier-preservation shim for the `shared/utils/providers` subpackage.
 *
 * WHY THIS FILE EXISTS. The god-package fix moved the implementation to
 * `./providers/index.ts`. The server resolves modules with Node ESM (`tsc` with
 * `moduleResolution: NodeNext`, and `tsx` at test/dev time), and neither maps
 * `@/shared/utils/providers.js` onto a directory index. Keeping this flat re-export file
 * keeps the historical specifier stable; the implementation and its entities stay in the
 * subpackage (this file declares none, so the god-package entityCount is unaffected).
 */
export * from './providers/index.js';
