import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { TFunction } from 'i18next';

import type { CockpitPendingSend, QuayFocusableObject, VoiceFailureReport } from '@/shared/types';
import { pinCockpitTargetSession } from '@/modules/cockpit/contract/cockpitFleetPort';
import type { CockpitFleetPort } from '@/modules/cockpit/contract/cockpitFleetPort';
import type { CockpitProject } from '@/modules/cockpit/contract/cockpitView';
import { useCockpitPushToTalk } from '@/modules/cockpit/hooks/useCockpitPushToTalk';
import type { CockpitHubConnection } from '@/modules/cockpit/hooks/useCockpitHub';
import type { CockpitEcho } from '@/modules/cockpit/workspace/hooks/useCockpitEcho';

export type CockpitDictationInput = {
  t: TFunction;
  hub: CockpitHubConnection;
  pendingSend: CockpitPendingSend | null;
  projects: CockpitProject[];
  focusables: QuayFocusableObject[];
  fleetPort: CockpitFleetPort;
  setEcho: Dispatch<SetStateAction<CockpitEcho | null>>;
  setPinNotice: Dispatch<SetStateAction<string | null>>;
  setVoiceNotice: Dispatch<SetStateAction<string | null>>;
  setSentProjectId: Dispatch<SetStateAction<string | null>>;
  armEcho: (text: string) => void;
  recordPendingTiming: (source: 'url' | 'intent' | 'pointer' | 'key', input: string) => void;
};

/**
 * The cockpit input half: the controlled box, dictation, and the send/pin actions.
 *
 * Dictation lands in the input box and nowhere else; confirming a send is a separate act. The
 * ONE submit path turns the phrase into an event — the hub decides intent vs. a send card — and
 * arms the echo before it leaves.
 */
export function useCockpitDictation({
  t,
  hub,
  pendingSend,
  projects,
  focusables,
  fleetPort,
  setEcho,
  setPinNotice,
  setVoiceNotice,
  setSentProjectId,
  armEcho,
  recordPendingTiming,
}: CockpitDictationInput) {
  // The input box's draft. The only page-local state the stage cannot derive: it is text being
  // typed, not cockpit state, and it must survive the round trip that follows submission.
  const [intentText, setIntentText] = useState('');
  // The textarea, so `/` can move focus into it without the box ever taking focus on load.
  const intentInputRef = useRef<HTMLTextAreaElement>(null);
  // The value the dictation is committed into: the box as it stood when THIS listen opened.
  const voiceBaseRef = useRef('');
  const previousVoiceStateRef = useRef<'idle' | 'recording' | 'transcribing'>('idle');

  // Dictation lands in the input box and nowhere else. Confirming a send is a separate act.
  const pushToTalk = useCockpitPushToTalk({
    onTranscript: useCallback((text: string) => {
      const base = voiceBaseRef.current.trim();
      setIntentText(base === '' ? text : `${base} ${text}`);
    }, []),
    onError: useCallback((failure: VoiceFailureReport) => {
      setVoiceNotice(typeof failure === 'string' ? failure : failure.code ?? 'VOICE_FAILED');
    }, [setVoiceNotice]),
    // The recogniser's hotwords: what the stage shows, plus the project names a person can say.
    candidates: useMemo(
      () => [
        ...projects.map((project) => project.name),
        ...focusables.flatMap((object) => [object.label, object.uri]),
      ],
      [focusables, projects],
    ),
    // While a confirmation is open, Space belongs to the confirmation, not to a new listen.
    enabled: pendingSend === null,
  });

  useEffect(() => {
    const previous = previousVoiceStateRef.current;
    previousVoiceStateRef.current = pushToTalk.state;
    if (pushToTalk.state === 'recording' && previous !== 'recording') {
      voiceBaseRef.current = intentText;
      setVoiceNotice(null);
    }
  }, [intentText, pushToTalk.state, setVoiceNotice]);

  /** The ONE submit path: the phrase becomes an event; the hub decides intent vs. a send card. */
  const handleSubmit = useCallback(
    (text: string) => {
      if (text.trim() === '') return;
      setIntentText('');
      setVoiceNotice(null);
      setPinNotice(null);
      recordPendingTiming('intent', text);
      // Arm the echo BEFORE the event leaves: the hub's answer may arrive on the very next frame.
      armEcho(text);
      hub.dispatch({ type: 'utterance', text });
    },
    [armEcho, hub, recordPendingTiming, setIntentText, setPinNotice, setVoiceNotice],
  );

  const confirmSend = useCallback(() => {
    const target = pendingSend?.target;
    hub.dispatch({ type: 'confirm' });
    setPinNotice(null);
    setEcho({ kind: 'done', text: t('cockpit.echoSent') });
    if (target?.projectId != null) setSentProjectId(target.projectId);
  }, [hub, pendingSend, setEcho, setPinNotice, setSentProjectId, t]);

  const cancelSend = useCallback(() => {
    hub.dispatch({ type: 'cancel' });
    setPinNotice(null);
    setEcho({ kind: 'done', text: t('cockpit.echoCancelled') });
  }, [hub, setEcho, setPinNotice, t]);

  /**
   * The send seam's explicit 「钉选」 action. It writes to the fleet registry, then tells the hub
   * the card is pinned; the hub is the one place the card's source is recorded.
   */
  const pinTarget = useCallback(async () => {
    const target = pendingSend?.target;
    if (target == null || target.projectId === null) return;
    const result = await pinCockpitTargetSession(fleetPort, target.projectId, target.sessionId);
    if (!result.ok) {
      setPinNotice(t('cockpit.pinRefused', { reason: result.reason }));
      return;
    }
    hub.dispatch({ type: 'pinTarget' });
    setPinNotice(t('cockpit.pinned'));
  }, [fleetPort, hub, pendingSend, setPinNotice, t]);

  return {
    intentText,
    setIntentText,
    intentInputRef,
    pushToTalk,
    handleSubmit,
    confirmSend,
    cancelSend,
    pinTarget,
  };
}
