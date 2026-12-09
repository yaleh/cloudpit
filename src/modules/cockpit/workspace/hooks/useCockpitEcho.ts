import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';

import type { CockpitPendingSend } from '@/shared/types';
import { parseCockpitIntent } from '@/modules/cockpit/contract/cockpitIntent';

/**
 * Every input gets an echo — the references' 「每次输入都有回声」 rule. The three shapes are the
 * product's: something was DONE, something CANNOT be done (with the reason and the next step),
 * or something needs CONFIRMATION. The first two disappear after a few seconds; a confirmation
 * stays exactly as long as the confirmation card does.
 */
type CockpitEchoKind = 'done' | 'refused' | 'confirm';

export type CockpitEcho = {
  kind: CockpitEchoKind;
  /** What happened / what was asked, in the person's own words where possible. */
  text: string;
  /** Refused only: why it could not be done. */
  reason?: string;
  /** Refused only: the next step the person can take. */
  next?: string;
};

/** How long a done/refused echo stays on screen. */
export const COCKPIT_ECHO_TTL_MS = 3_000;

export type CockpitEchoInput = {
  t: TFunction;
  pendingSend: CockpitPendingSend | null;
  rev: number;
  view: unknown;
  focusUri: string | null;
};

/**
 * The echo state plus the page-local notices (`pinNotice`, `voiceNotice`, `sentProjectId`).
 *
 * `armEcho` is called by the ONE submit path before the event leaves, so the hub's answer —
 * which may arrive on the very next frame — is attributed to this phrase and this stage.
 */
export function useCockpitEcho({ t, pendingSend, rev, view, focusUri }: CockpitEchoInput) {
  // The answer to the last input: done / refused+reason+next / awaiting confirmation.
  const [echo, setEcho] = useState<CockpitEcho | null>(null);
  // The result of the last pin attempt, shown beside the card. `null` means no attempt.
  const [pinNotice, setPinNotice] = useState<string | null>(null);
  // The dictation chain's own failure sentence, shown where the cockpit's other notices are.
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  // The project whose target conversation just received a message, shown on the strip until the
  // next submission. UI feedback for the person; the hub's `pendingSend` is the real card.
  const [sentProjectId, setSentProjectId] = useState<string | null>(null);

  // The echo arm: true between submitting a phrase and the hub answering it, so an unrelated
  // hub frame cannot be reported as "your input did". `echoSubmitRevRef` is the hub revision
  // the phrase was sent at, so a repeat of the SAME view still produces a done echo.
  const echoArmedRef = useRef(false);
  const echoSubmitRevRef = useRef(0);
  // The phrase the armed echo is about, so the done sentence can quote it.
  const lastSubmittedTextRef = useRef('');
  // The stage (view + focus) as it was when the phrase left, so an echo can tell a zoom that
  // opened something from one the hub accepted but had nothing to open.
  const echoSubmitStageRef = useRef('');

  /** Arm the echo for a submitted phrase, capturing the stage it was sent from. */
  const armEcho = useCallback(
    (text: string) => {
      // Arm the echo BEFORE the event leaves: the hub's answer may arrive on the very next frame.
      echoArmedRef.current = true;
      echoSubmitRevRef.current = rev;
      lastSubmittedTextRef.current = text;
      echoSubmitStageRef.current = JSON.stringify([view, focusUri]);
    },
    [focusUri, rev, view],
  );

  // Every input gets an echo. The hub's answer is what decides which of the three shapes it is:
  // a confirmation card (needs confirmation), an unmatched phrase (refused, with the reason and
  // the next step), or any other hub revision after a submit (done — including a repeat of the
  // view the person is already on).
  useEffect(() => {
    const pending = pendingSend;
    if (pending !== null) {
      echoArmedRef.current = false;
      if (pending.target === null) {
        setEcho({
          kind: 'refused',
          text: t('cockpit.echoUnmatched', { text: pending.text }),
          reason:
            pending.reason === 'no-focus'
              ? t('cockpit.noFocusTarget', { text: pending.text })
              : t('cockpit.noTargetSession', { text: pending.text }),
          next: t('cockpit.echoUnmatchedNext'),
        });
      } else {
        setEcho({ kind: 'confirm', text: t('cockpit.echoConfirm', { text: pending.text }) });
      }
      return;
    }
    if (!echoArmedRef.current) return;
    if (rev <= echoSubmitRevRef.current) return;
    echoArmedRef.current = false;
    const submitted = lastSubmittedTextRef.current;
    // A zoom the hub accepted but that changed neither view nor focus opened nothing: say so
    // instead of a green 「Done」 over an unchanged stage.
    const stageNow = JSON.stringify([view, focusUri]);
    const zoomWithoutEffect =
      parseCockpitIntent(submitted, { visible: [], projects: [] }).kind === 'zoom-in' &&
      stageNow === echoSubmitStageRef.current;
    setEcho(
      zoomWithoutEffect
        ? {
            kind: 'refused',
            text: t('cockpit.echoNoEffect', { text: submitted }),
            next: t('cockpit.echoNoEffectNext'),
          }
        : { kind: 'done', text: t('cockpit.echoDone', { text: submitted }) },
    );
  }, [focusUri, pendingSend, rev, t, view]);

  // The done/refused echo disappears after a few seconds; a confirmation lives exactly as long
  // as the card it belongs to.
  useEffect(() => {
    if (echo === null || echo.kind === 'confirm') return undefined;
    const timer = window.setTimeout(() => setEcho(null), COCKPIT_ECHO_TTL_MS);
    return () => window.clearTimeout(timer);
  }, [echo]);

  return {
    echo,
    setEcho,
    armEcho,
    pinNotice,
    setPinNotice,
    voiceNotice,
    setVoiceNotice,
    sentProjectId,
    setSentProjectId,
  };
}
