/**
 * The one React binding for a React-free controller.
 *
 * `useController` owns nothing: the controller factory owns the state, the
 * rules and the effects. This hook creates it once, hands it the current
 * inputs on every render (a changed input is a new body pass), subscribes the
 * component to its snapshot, and brackets its effects with mount/unmount.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';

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
  // (the component is already rendering from the new snapshot).
  controller.setInputs(inputs);
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  useEffect(() => {
    controller.mount();
    return () => controller.unmount();
  }, [controller]);
  return snapshot;
}
