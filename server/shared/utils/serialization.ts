/**
 * Specifier-preservation shim for the `shared/utils/serialization` subpackage.
 *
 * WHY THIS FILE EXISTS. The god-package fix moved the implementation to
 * `./serialization/index.ts`. A bare `X.ts -> X/index.ts` rename preserves the `X.js`
 * specifier only for bundlers; the SERVER resolves modules with Node ESM (`tsc` with
 * `moduleResolution: NodeNext`, and `tsx` at test/dev time), and neither maps
 * `@/shared/utils/serialization.js` onto a directory index — NodeNext reports TS2307 and
 * tsx falls back to looking for a package named `@/shared`. Existing deep importers
 * (`readNullableTrimmedString` in the notification-channel endpoints repository and the
 * desktop-notifications websocket service) keep their specifier; the implementation and
 * its entities stay in the subpackage (this file declares none, so the god-package
 * entityCount is unaffected).
 */
export * from './serialization/index.js';
