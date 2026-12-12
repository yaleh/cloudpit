import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { TFunction } from 'i18next';

import { api } from '@/shared/api';
import { copyTextToClipboard } from '@/shared/utils';
import type {
  SessionAddress,
  SessionAddressKind,
  SessionAddressLifetime,
  SessionAddressReason,
} from '@/shared/types';

/**
 * The state one address copy control can be in.
 *
 * `unavailable` is a state, not an error: the server answered with a stable
 * reason (no live host, no deliverable thread, a conversation agy no longer
 * owns), and the control says so instead of pretending the copy failed. Keeping
 * it distinct is what lets every surface render the SAME sentence for the same
 * cause — a generic error would collapse six causes into one shrug.
 */
export type SessionAddressCopyState =
  | 'idle'
  | 'loading'
  | 'copying'
  | 'copied'
  | 'error'
  | 'unavailable';

/**
 * The technical identifiers the diagnostic disclosure lists.
 *
 * Deliberately NOT the main copy payload: the button copies `addressValue` and
 * nothing else. These fields are debugging facts — which Cloudpit session, which
 * provider id, which channel and how long it lives — and a Provider ID is never
 * substituted for the address or for the app session id.
 */
export type SessionAddressDiagnostics = {
  appSessionId: string | null;
  providerSessionId: string | null;
  addressValue: string | null;
  kind: SessionAddressKind;
  lifetime: SessionAddressLifetime;
  hostId: string | null;
  pid: number | null;
};

/** One resolved address plus the identifiers its disclosure shows. */
export type SessionAddressSource = {
  address: SessionAddress;
  diagnostics: SessionAddressDiagnostics;
};

type HostsListing = {
  data?: {
    hosts?: Array<{
      hostId?: string;
      pid?: number | null;
      bindings?: Array<{
        appSessionId?: string;
        providerSessionId?: string | null;
        address?: SessionAddress;
        sendAddress?: string | null;
        peerName?: string | null;
      }>;
    }>;
    sessions?: Array<{ appSessionId?: string; providerSessionId?: string | null }>;
  };
};

const UNAVAILABLE_ADDRESS: SessionAddress = {
  value: null,
  available: false,
  reason: 'host-not-running',
  kind: 'none',
  lifetime: 'none',
};

/** The i18n suffix for one stable reason code, so every surface words it once. */
export function sessionAddressReasonKey(reason: SessionAddressReason): string {
  switch (reason) {
    case 'host-not-running': return 'resident.statusBar.addressReason.hostNotRunning';
    case 'no-provider-session': return 'resident.statusBar.addressReason.noProviderSession';
    case 'process-peer-name-missing': return 'resident.statusBar.addressReason.processPeerNameMissing';
    case 'conversation-not-found': return 'resident.statusBar.addressReason.conversationNotFound';
    case 'thread-not-hosted': return 'resident.statusBar.addressReason.threadNotHosted';
    case 'thread-not-deliverable': return 'resident.statusBar.addressReason.threadNotDeliverable';
    case 'provider-has-no-address': return 'resident.statusBar.addressReason.providerHasNoAddress';
  }
}

/**
 * The one address-copy controller every entry point shares.
 *
 * The Resident popup, the desktop session menu and the mobile sheet all render
 * this hook's state and call its `handleCopyAction`; none of them decides what
 * to copy. That is the unified contract in one place: the value comes from the
 * server's address object, the labels come from one set of i18n keys, and an
 * unavailable address never turns into a copy of a fallback id.
 *
 * `source` is supplied by a caller that already holds the live listing (the
 * Resident panel reads the one-second snapshot). Without it, `setOptionsOpen`
 * fetches the single-session listing when a menu opens — the sidebar must not
 * read one listing per row on mount. Requests carry a sequence so a reply that
 * arrives after the menu moved on is discarded.
 */
export function useSessionAddressCopy({
  sessionId,
  t,
  source = null,
  autoLoad = false,
}: {
  sessionId: string;
  t: TFunction;
  source?: SessionAddressSource | null;
  autoLoad?: boolean;
}) {
  const [remote, setRemote] = useState<SessionAddressSource | null>(null);
  const [copyState, setCopyState] = useState<SessionAddressCopyState>('idle');
  const requestRef = useRef(0);

  const resolved = source ?? remote;
  const address = resolved?.address ?? null;
  const diagnostics = resolved?.diagnostics ?? null;

  const load = useCallback(async () => {
    const requestId = ++requestRef.current;
    setCopyState('loading');
    try {
      const response = await api.sessionHostState(sessionId);
      const body = (await response.json()) as HostsListing;
      if (!response.ok || !body?.data) {
        throw new Error('Session address is unavailable');
      }

      // The binding is the address's owner; the host it sits on supplies the
      // diagnostic host id and pid. A session with no host is a real reading,
      // not a failed fetch: the address is unavailable for that reason.
      const host = (body.data.hosts ?? []).find((candidate) => (
        (candidate.bindings ?? []).some((binding) => binding.appSessionId === sessionId)
      ));
      const binding = host?.bindings?.find((candidate) => candidate.appSessionId === sessionId);
      const stateRow = body.data.sessions?.find((row) => row.appSessionId === sessionId);
      const addressValue = binding?.address ?? {
        ...UNAVAILABLE_ADDRESS,
        value: null,
        // A legacy payload without `address` still states a string; treat that
        // as an unavailable unified address rather than copying it.
        reason: binding?.sendAddress ? 'provider-has-no-address' : 'host-not-running',
      };
      const next: SessionAddressSource = {
        address: addressValue,
        diagnostics: {
          appSessionId: binding?.appSessionId ?? sessionId,
          providerSessionId: binding?.providerSessionId ?? stateRow?.providerSessionId ?? null,
          addressValue: addressValue.value,
          kind: addressValue.kind,
          lifetime: addressValue.lifetime,
          hostId: host?.hostId ?? null,
          pid: host?.pid ?? null,
        },
      };

      if (requestId !== requestRef.current) return;
      setRemote(next);
      setCopyState(next.address.available ? 'idle' : 'unavailable');
    } catch {
      if (requestId !== requestRef.current) return;
      setRemote({
        address: UNAVAILABLE_ADDRESS,
        diagnostics: {
          appSessionId: sessionId,
          providerSessionId: null,
          addressValue: null,
          kind: 'none',
          lifetime: 'none',
          hostId: null,
          pid: null,
        },
      });
      setCopyState('error');
    }
  }, [sessionId]);

  const copy = useCallback(async () => {
    if (!address?.available || !address.value) {
      setCopyState('unavailable');
      return;
    }
    setCopyState('copying');
    const didCopy = await copyTextToClipboard(address.value);
    setCopyState(didCopy ? 'copied' : 'error');
  }, [address]);

  // A caller that supplies the live address (the Resident panel) does not fetch;
  // it only mirrors the server's availability into its local control state. A
  // snapshot with the same answer preserves `copied` (a new object arrives every
  // poll); only a change of availability moves the control.
  const sourceAvailable = source?.address.available;
  useEffect(() => {
    if (!source) return;
    setCopyState((previous) => {
      if (!source.address.available) return 'unavailable';
      return previous === 'unavailable' ? 'idle' : previous;
    });
  }, [source, sourceAvailable]);

  useEffect(() => {
    if (autoLoad) {
      void load();
    }
  }, [autoLoad, load]);

  const reset = useCallback(() => {
    requestRef.current += 1;
    if (source) {
      setCopyState(source.address.available ? 'idle' : 'unavailable');
    } else {
      setRemote(null);
      setCopyState('idle');
    }
  }, [source]);

  const setOptionsOpen = useCallback((open: boolean) => {
    if (open) {
      void load();
    } else {
      reset();
    }
  }, [load, reset]);

  // A failed fetch leaves nothing to copy, so the same control retries the
  // fetch instead; a failed clipboard write has a value and retries the write.
  const handleCopyAction = useCallback(() => {
    if (copyState === 'error' && !address?.value) {
      void load();
    } else {
      void copy();
    }
  }, [address?.value, copy, copyState, load]);

  const unavailableLabel = address?.reason
    ? t(sessionAddressReasonKey(address.reason))
    : t('resident.statusBar.addressUnavailable');

  const copyLabel = copyState === 'loading'
    ? t('resident.statusBar.addressLoading')
    : copyState === 'copied'
      ? t('resident.statusBar.addressCopied')
      : copyState === 'unavailable'
        ? unavailableLabel
        : copyState === 'error'
          ? address?.value
            ? t('resident.statusBar.addressCopyFailed')
            : t('resident.statusBar.addressUnavailable')
          : t('resident.statusBar.copyAddress');

  return {
    address,
    diagnostics,
    copyState,
    copyLabel,
    unavailableLabel,
    setOptionsOpen,
    load,
    handleCopyAction,
    isCopyPending: copyState === 'loading' || copyState === 'copying',
    isCopyDisabled: copyState === 'unavailable' || (!address?.available && copyState !== 'error'),
    CopyStateIcon: copyState === 'copied' ? Check : Copy,
  };
}
