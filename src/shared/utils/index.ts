/**
 * The browser-wide utility barrel for the concerns split out of the former single
 * `src/shared/utils.ts`, so the `shared` god-package entity budget
 * (archguard `tooManyEntities`) counts this package's declarations under `shared/utils`
 * instead of the `shared` root.
 *
 * Only concerns whose modules import nothing from `@/shared/types` live here: a
 * `shared/utils` file importing a `shared`-root type would close the directory cycle
 * `shared <-> shared/utils` against `src/shared/utils.ts`'s re-export edge. Files that
 * need those types stay in `utils.ts` (kept below the 50-entity threshold), which is
 * also the addressable entry for `@/shared/utils` and `@/shared/utils.js`.
 *
 * Every module here is a leaf that imports only bare packages, never this barrel, so the
 * split adds no file-level cycle.
 */
export * from './attachmentPolicy.js';
export * from './classNames.js';
export * from './clipboard.js';
export * from './editableTarget.js';
export * from './notificationSound.js';
export * from './numbers.js';
export * from './platform.js';
export * from './providerDisplay.js';
export * from './records.js';
export * from './stores.js';
