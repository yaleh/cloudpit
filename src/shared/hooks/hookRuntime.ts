/**
 * A React-free runtime for the state owners that used to live inside React hooks.
 *
 * Why this exists
 * ---------------
 * The chat/voice/workspace state machines were written as component hooks: their
 * state sat in `useState`/`useRef`, their derivations in `useMemo`, and their
 * side effects in `useEffect`. That made the rules reachable only by rendering
 * React — a controller test had to mount a component to assert a rule.
 *
 * The owners are now factories (`createSessionStore`, `createGitPanelController`,
 * …). Each factory executes the SAME hook body, unchanged in shape, against this
 * runtime instead of React. The runtime provides the four call-order primitives
 * the body needs:
 *
 * - `useState` / `useRef`: stable slots, one per call position;
 * - `useMemo` / `useCallback`: dependency-compared slots;
 * - `useEffect` / `useLayoutEffect`: dependency-compared effects with cleanups,
 *   deferred until the owner is mounted and repeated after every dependency
 *   change.
 *
 * The React binding is then only a `useSyncExternalStore` subscription to
 * `getSnapshot()`, and every rule can be driven from a plain test.
 *
 * Effect phase (why the binding flushes, rather than the render pass)
 * -------------------------------------------------------------------
 * A React-bound owner renders inside React's render phase: `setInputs` runs the
 * body while the DOM still holds the previous commit. Flushing effects there
 * would run a layout effect against the layout it rendered against, not the one
 * its commit produces — for the transcript's growth follow that reads the old
 * `scrollHeight`, judges the pane already pinned, and leaves the write to the
 * one-frame-late ResizeObserver fallback. So `setInputs` never flushes while a
 * subscriber is present; the binding flushes layout effects from React's
 * `useLayoutEffect` (after the DOM mutation, before paint) and passive effects
 * from `useEffect` (after paint). A controller with no subscriber — the plain
 * controller tests — keeps the synchronous render-and-flush pass.
 *
 * Deliberate simplifications (documented, not hidden)
 * ---------------------------------------------------
 * - No context, transitions or Suspense; none of the owners use them.
 * - A state write outside an effect renders synchronously. React batches
 *   writes inside one event handler; here each write is its own pass. The
 *   observable values, effect dependencies and cleanups are the same — only the
 *   number of passes differs.
 * - Effects are deferred until `mount()`, exactly like React's commit, and a
 *   remount re-runs them (StrictMode's mount/unmount/mount is therefore safe).
 *
 * Owner commands and their write paths are listed per controller; this module
 * holds no state of its own, so an owner factory is the whole state boundary.
 */

/** A dependency array; `undefined` means "every render", as in React. */
export type HookDeps = readonly unknown[] | undefined;

/** The structural stand-in for React's `MutableRefObject`. */
export type MutableRef<T> = { current: T };

export type ReactFreeHooks = {
  useState<T>(initial: T | (() => T)): [T, (action: T | ((previous: T) => T)) => void];
  useRef<T>(initial: T): MutableRef<T>;
  useMemo<T>(factory: () => T, deps?: readonly unknown[]): T;
  useCallback<T extends (...args: never[]) => unknown>(callback: T, deps?: readonly unknown[]): T;
  useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  useLayoutEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
};

type StateSlot = {
  kind: 'state';
  value: unknown;
  set: (action: unknown) => void;
};

type RefSlot = { kind: 'ref'; ref: MutableRef<unknown> };

type MemoSlot = { kind: 'memo'; value: unknown; deps: HookDeps };

type CallbackSlot = { kind: 'callback'; value: unknown; deps: HookDeps };

type EffectSlot = {
  kind: 'effect';
  layout: boolean;
  deps: HookDeps;
  effect: (() => void | (() => void)) | undefined;
  cleanup: (() => void) | undefined;
  pending: boolean;
};

type Slot = StateSlot | RefSlot | MemoSlot | CallbackSlot | EffectSlot;

/** What a React wrapper needs: a snapshot plus a subscription. */
export type ControllerRuntime<Inputs, Snapshot> = {
  /** The last value the owner body returned. Stable between renders. */
  getSnapshot(): Snapshot;
  subscribe(listener: () => void): () => void;
  /** Hands changed inputs to the body and re-renders silently (no notify). */
  setInputs(inputs: Inputs): void;
  /** Runs the deferred layout effects; the binding calls it after React's DOM
   *  mutation and before paint. */
  flushLayoutEffects(): void;
  /** Runs the deferred passive effects; the binding calls it after paint. */
  flushPassiveEffects(): void;
  /** Runs the deferred effects; called from the wrapper's mount effect. */
  mount(): void;
  /** Runs every cleanup; the owner can be mounted again afterwards. */
  unmount(): void;
  /** Unmounts permanently and drops every subscriber. */
  dispose(): void;
};

/**
 * `previous === undefined || next === undefined` means "no dependency array",
 * which React treats as "run every render" — so it can never compare equal.
 */
function sameDeps(previous: HookDeps, next: HookDeps): boolean {
  if (previous === undefined || next === undefined) return false;
  if (previous.length !== next.length) return false;
  for (let index = 0; index < next.length; index += 1) {
    if (!Object.is(previous[index], next[index])) return false;
  }
  return true;
}

/**
 * Creates one owner instance. `body` is the former hook body; it must call the
 * runtime hooks in a stable order on every pass (the React rules of hooks,
 * unchanged).
 */
export function createControllerRuntime<Inputs extends object, Snapshot>(
  body: (hooks: ReactFreeHooks, inputs: Inputs) => Snapshot,
  initialInputs: Inputs,
): ControllerRuntime<Inputs, Snapshot> {
  const slots: Slot[] = [];
  const listeners = new Set<() => void>();
  let cursor = 0;
  let inputs = initialInputs;
  let snapshot: Snapshot | undefined;
  let rendered = false;
  let rendering = false;
  let dirty = false;
  let mounted = false;
  let disposed = false;

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const flushEffects = (layout: boolean): void => {
    for (const slot of slots) {
      if (slot.kind !== 'effect' || !slot.pending || slot.layout !== layout) continue;
      slot.pending = false;
      const cleanup = slot.cleanup;
      slot.cleanup = undefined;
      if (cleanup) cleanup();
      const effectCleanup = slot.effect?.();
      slot.cleanup = typeof effectCleanup === 'function' ? effectCleanup : undefined;
    }
  };

  const renderNow = (flush = true): void => {
    if (rendering || disposed) {
      if (rendering) dirty = true;
      return;
    }
    rendering = true;
    try {
      do {
        dirty = false;
        cursor = 0;
        snapshot = body(hooks, inputs);
        rendered = true;
        if (mounted && flush) {
          flushEffects(true);
          flushEffects(false);
        }
      } while (dirty && !disposed);
    } finally {
      rendering = false;
    }
  };

  const requestRender = (): void => {
    if (disposed) return;
    if (rendering) {
      dirty = true;
      return;
    }
    if (!mounted) {
      dirty = true;
      return;
    }
    // With React subscribed, the store mutation is visible immediately but the
    // render and its effects are React's job: the body runs now (so
    // `getSnapshot()` is a NEW reference and React sees the change) but effects
    // wait for the commit the notification schedules. This is what keeps an
    // update outside `act`/an event handler from flushing an effect before
    // React would have. With no subscriber (a plain controller test), render
    // with effects so `getSnapshot()` reflects the write.
    if (listeners.size > 0) {
      renderNow(false);
      notify();
      return;
    }
    renderNow();
  };

  const takeSlot = (): Slot | undefined => {
    const slot = slots[cursor];
    cursor += 1;
    return slot;
  };

  const writeState = (slot: StateSlot, action: unknown): void => {
    const next = typeof action === 'function'
      ? (action as (previous: unknown) => unknown)(slot.value)
      : action;
    if (Object.is(next, slot.value)) return;
    slot.value = next;
    dirty = true;
    requestRender();
  };

  const hooks: ReactFreeHooks = {
    useState<T>(initial: T | (() => T)): [T, (action: T | ((previous: T) => T)) => void] {
      let slot = takeSlot() as StateSlot | undefined;
      if (!slot) {
        const value = typeof initial === 'function' ? (initial as () => T)() : initial;
        slot = { kind: 'state', value, set: () => undefined };
        slot.set = (action: unknown) => writeState(slot as StateSlot, action);
        slots.push(slot);
      }
      return [slot.value as T, slot.set as (action: T | ((previous: T) => T)) => void];
    },

    useRef<T>(initial: T): MutableRef<T> {
      let slot = takeSlot() as RefSlot | undefined;
      if (!slot) {
        slot = { kind: 'ref', ref: { current: initial } };
        slots.push(slot);
      }
      return slot.ref as MutableRef<T>;
    },

    useMemo<T>(factory: () => T, deps?: readonly unknown[]): T {
      let slot = takeSlot() as MemoSlot | undefined;
      if (!slot) {
        slot = { kind: 'memo', value: factory(), deps };
        slots.push(slot);
      } else if (!sameDeps(slot.deps, deps)) {
        slot.value = factory();
        slot.deps = deps;
      }
      return slot.value as T;
    },

    useCallback<T extends (...args: never[]) => unknown>(callback: T, deps?: readonly unknown[]): T {
      let slot = takeSlot() as CallbackSlot | undefined;
      if (!slot) {
        slot = { kind: 'callback', value: callback, deps };
        slots.push(slot);
      } else if (!sameDeps(slot.deps, deps)) {
        slot.value = callback;
        slot.deps = deps;
      }
      return slot.value as T;
    },

    useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void {
      registerEffect(effect, deps, false);
    },

    useLayoutEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void {
      registerEffect(effect, deps, true);
    },
  };

  function registerEffect(
    effect: () => void | (() => void),
    deps: HookDeps,
    layout: boolean,
  ): void {
    let slot = takeSlot() as EffectSlot | undefined;
    if (!slot) {
      slot = { kind: 'effect', layout, deps: undefined, effect: undefined, cleanup: undefined, pending: true };
      slot.deps = deps;
      slot.effect = effect;
      slots.push(slot);
      return;
    }
    if (!sameDeps(slot.deps, deps)) {
      slot.deps = deps;
      slot.effect = effect;
      slot.pending = true;
    }
  }

  // The initial pass runs during the factory call, so the wrapper has a
  // snapshot in its first render. Effects wait for `mount()`, mirroring React's
  // commit boundary — a factory must not open a socket during render.
  renderNow();

  const unmount = (): void => {
    if (!mounted) return;
    mounted = false;
    for (let index = slots.length - 1; index >= 0; index -= 1) {
      const slot = slots[index];
      if (slot?.kind === 'effect' && slot.cleanup) {
        const cleanup = slot.cleanup;
        slot.cleanup = undefined;
        cleanup();
      }
    }
  };

  return {
    getSnapshot: () => snapshot as Snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /**
     * Hands the current inputs to the owner and re-renders its body silently.
     *
     * Called on EVERY React render, not only when an input value changes: the
     * former hook bodies re-read the session store and other module-level
     * sources during render, so a parent render is itself an input. Dependency
     * arrays still decide which effects re-run, exactly as in React.
     *
     * With a subscriber the body pass is React's render phase — the DOM is
     * still the previous commit's — so effects are left pending for the
     * binding's commit-phase flushes. Without one (a plain controller test)
     * render and effects stay one synchronous pass.
     */
    setInputs(next: Inputs): void {
      if (disposed) return;
      inputs = next;
      if (rendering) {
        dirty = true;
        return;
      }
      renderNow(listeners.size === 0);
    },
    flushLayoutEffects(): void {
      if (disposed || !mounted) return;
      flushEffects(true);
    },
    flushPassiveEffects(): void {
      if (disposed || !mounted) return;
      flushEffects(false);
    },
    mount(): void {
      if (disposed || mounted) return;
      mounted = true;
      // Everything an unmount cleaned up must run again on a remount.
      for (const slot of slots) {
        if (slot.kind === 'effect') slot.pending = true;
      }
      if (!rendered || dirty) renderNow();
      else {
        flushEffects(true);
        flushEffects(false);
      }
    },
    unmount,
    dispose(): void {
      if (disposed) return;
      unmount();
      disposed = true;
      listeners.clear();
    },
  };
}
