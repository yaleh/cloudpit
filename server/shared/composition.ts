/**
 * The declarative composition contract every feature module speaks.
 *
 * `server/index.ts` is the process's single composition root. Before this
 * contract it held every feature's route mounts, port installs and service
 * construction inline, so adding a module meant editing the same 3,000-line
 * file every other module also edits — a merge-conflict hotspot and, worse, a
 * place where a new module could quietly reorder another module's boot.
 *
 * A {@link CompositionModule} is one module's whole boot contribution: a
 * `compose()` that performs the wiring that module owns and nothing else. The
 * root builds an ORDERED table of them and runs the table once, in order. The
 * marginal cost of a new module is therefore a module file that exports its
 * `compose()` plus one line in the table — not a new block inside the root.
 *
 * This file deliberately imports nothing from `server/modules/**`: it is the
 * contract leaf, and AC-394 forbids `server/shared` growing an edge back into
 * the module tree. The root supplies the app, the auth middleware and the
 * module's own collaborators; a module's `compose()` receives whatever its
 * own assembly needs.
 */
export interface CompositionModule {
  /** Stable name, used by the root's readings and by the registration criterion. */
  readonly name: string;
  /** Perform this module's boot wiring (mount routes, install ports, build services). */
  compose(): void;
}

export interface CompositionTable {
  /** The modules in boot order. */
  readonly modules: readonly CompositionModule[];
  /** Run every module's `compose()` once, in order. Returns the names, for evidence. */
  run(): string[];
}

/**
 * Build an ordered composition table. Builders are plain values, so an array
 * literal evaluates each module's `compose` factory in source order — the same
 * order the root used to spell out inline.
 */
export function createCompositionTable(modules: readonly CompositionModule[]): CompositionTable {
  return {
    modules,
    run(): string[] {
      for (const module of modules) {
        module.compose();
      }
      return modules.map((module) => module.name);
    },
  };
}

/**
 * Define one module's boot contribution. The helper exists so a module file
 * names itself once and a one-line table entry stays one line.
 */
export function defineCompositionModule(name: string, compose: () => void): CompositionModule {
  return { name, compose };
}
