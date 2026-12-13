/**
 * The one React binding for a React-free controller.
 *
 * `useController` owns nothing: the controller factory owns the state, the
 * rules and the effects. This hook creates it once, hands it the current
 * inputs on every render (a changed input is a new body pass), subscribes the
 * component to its snapshot, and brackets its effects with mount/unmount.
 *
 * The inputs are handed over during React's render phase, where the DOM is the
 * previous commit's. Effects are flushed from this hook's own commit-phase
 * effects instead — layout effects from `useLayoutEffect`, after React has
 * mutated the DOM and before paint, passive effects from `useEffect` after
 * paint — so an owner layout effect always measures the layout its component
 * just committed.
 */
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';

import type { ControllerRuntime } from '@/shared/hooks/hookRuntime';

export function useController<Inputs extends object, Snapshot>(
  create: (inputs: Inputs) => ControllerRuntime<Inputs, Snapshot>,
  inputs: Inputs,
): Snapshot {
  const controllerRef = useRef<ControllerRuntime<Inputs, Snapshot> | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = create(inputs);
  }
  const controller = controllerRef.current;
  // During this render: reflect changed inputs synchronously, without notifying
  // (the component is already rendering from the new snapshot). Effects stay
  // pending: this is the render phase, not a commit.
  controller.setInputs(inputs);
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  // Commit phases, in React's order: the DOM mutation is done before the first
  // one, and the first paint happens between them. The mount bracket opens in
  // the passive phase (as before), so on the first commit the layout flush is a
  // no-op and `mount` runs every deferred effect.
  useLayoutEffect(() => {
    controller.flushLayoutEffects();
  });
  useEffect(() => {
    controller.mount();
    return () => controller.unmount();
  }, [controller]);
  useEffect(() => {
    controller.flushPassiveEffects();
  });
  return snapshot;
}
