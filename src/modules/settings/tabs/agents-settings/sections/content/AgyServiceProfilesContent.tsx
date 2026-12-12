import { Loader2, Plus, Save, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useAgyServiceProfiles } from '@/modules/settings/hooks/useAgyServiceProfiles';
import { Button, Input } from '@/shared/ui';

/**
 * Settings → Agents → agy → Service profiles.
 *
 * WHAT THE PANEL EXPOSES, and what it must never expose:
 *
 *  - Google Official is the implicit first profile. It uses agy's own native authentication
 *    (`google-native`), so it carries no base URL, no wire protocol and no secret field.
 *  - Every storable profile names its route: a `gemini-compatible` profile is the migrated
 *    legacy endpoint (`gemini-api-key`, `GOOGLE_GEMINI_BASE_URL` / `GEMINI_API_KEY`), while a
 *    `gateway` profile is the ACP gateway route (`gateway-acp`, the measured `openai` wire
 *    protocol). The two are rendered with different auth badges and are never conflated.
 *  - A secret is WRITE-ONLY. The reading says only whether one is stored; the password input
 *    starts blank, a blank save keeps the stored key, and no secret value is ever rendered.
 *
 * The legacy Gemini-compatible editor below this panel is kept for compatibility; this panel
 * is the named-profile replacement the runtime will bind sessions to.
 *
 * `data-agy-profiles-*` attributes are this panel's declaration of state for the UI scenario
 * and the criterion.
 */
const fieldClass = 'h-9 rounded-lg bg-background font-mono text-xs';

const AUTH_LABEL: Record<string, string> = {
  'google-native': 'agyServiceProfiles.auth.googleNative',
  'gemini-api-key': 'agyServiceProfiles.auth.geminiApiKey',
  'gateway-acp': 'agyServiceProfiles.auth.gatewayAcp',
};

const STATE_LABEL: Record<string, string> = {
  native: 'agyServiceProfiles.state.native',
  configured: 'agyServiceProfiles.state.configured',
  'missing-secret': 'agyServiceProfiles.state.missingSecret',
  unconfigured: 'agyServiceProfiles.state.unconfigured',
};

export default function AgyServiceProfilesContent() {
  const { t } = useTranslation('settings');
  const {
    reading,
    drafts,
    status,
    error,
    official,
    load,
    addProfile,
    removeProfile,
    updateDraft,
    save,
  } = useAgyServiceProfiles();
  const busy = status !== 'idle';

  return (
    <div
      className="space-y-4"
      data-agy-profiles={status}
      data-agy-profiles-error={error?.kind ?? ''}
      data-agy-profiles-path={reading?.path ?? ''}
    >
      <section className="rounded-2xl border border-border/70 bg-muted/20 p-4 shadow-sm">
        <p className="text-sm font-semibold text-foreground">{t('agyServiceProfiles.title')}</p>
        <p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">
          {t('agyServiceProfiles.description')}
        </p>
        {reading !== null && (
          <p className="mt-2 break-all text-[11px] text-muted-foreground" data-testid="agy-profiles-path">
            {t('agyServiceProfiles.settingsPath', { path: reading.path })}
          </p>
        )}
        {status === 'loading' && (
          <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {t('agyServiceProfiles.loading')}
          </p>
        )}
        {error?.kind === 'load' && (
          <div role="alert" className="mt-3 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {t('agyServiceProfiles.loadError', { message: error.message })}
            <Button type="button" variant="ghost" size="sm" className="ml-2 h-7 rounded-lg" onClick={() => void load()}>
              {t('agyServiceProfiles.retry')}
            </Button>
          </div>
        )}
      </section>

      {/* The implicit Google Official profile: native auth, no editable fields, no secret. */}
      {official !== null && (
        <section
          className="rounded-2xl border border-border/70 bg-background/70 p-4"
          data-agy-profile-id={official.id}
          data-agy-profile-kind={official.kind}
          data-agy-profile-auth={official.auth.method}
          data-agy-profile-state={official.auth.state}
          data-agy-profile-secret-set={String(official.secret.set)}
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-foreground">{t('agyServiceProfiles.official')}</span>
            <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              {t(AUTH_LABEL[official.auth.method] ?? 'agyServiceProfiles.auth.unknown')}
            </span>
            <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
              {t(STATE_LABEL[official.auth.state] ?? 'agyServiceProfiles.state.unconfigured')}
            </span>
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {t('agyServiceProfiles.officialHint')}
          </p>
        </section>
      )}

      {reading !== null && drafts.length > 0 && (
        <div className="space-y-3">
          {drafts.map((draft) => {
            // The stored row a draft came from. Read by `previousId` first: once the id is
            // edited the reading still names the OLD id, because nothing has been saved yet,
            // and matching on the new one would draw the card as an unconfigured blank —
            // dropping the "secret stored" badge on the very edit that keeps that secret.
            const saved = reading.serviceProfiles.find((profile) =>
              profile.kind !== 'google-official'
              && profile.id === (draft.previousId ?? draft.id),
            );
            const authMethod = draft.kind === 'gateway' ? 'gateway-acp' : 'gemini-api-key';
            const state = saved?.auth.state ?? 'unconfigured';
            return (
              <section
                key={draft.draftKey}
                className="space-y-3 rounded-2xl border border-border/70 bg-background/70 p-4"
                data-agy-profile-id={draft.id}
                data-agy-profile-kind={draft.kind}
                data-agy-profile-auth={authMethod}
                data-agy-profile-state={state}
                data-agy-profile-secret-set={String(saved?.secret.set ?? false)}
                data-agy-profile-legacy={String(saved?.legacy ?? false)}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-foreground">
                    {draft.label.trim() !== '' ? draft.label : t('agyServiceProfiles.newProfile')}
                  </span>
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {t(AUTH_LABEL[authMethod] ?? 'agyServiceProfiles.auth.unknown')}
                  </span>
                  {saved?.legacy === true && (
                    <span
                      className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300"
                      data-agy-profile-legacy-badge
                    >
                      {t('agyServiceProfiles.legacyBadge')}
                    </span>
                  )}
                  <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
                    {t(STATE_LABEL[state] ?? 'agyServiceProfiles.state.unconfigured')}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="ml-auto h-7 rounded-lg text-destructive"
                    data-agy-profile-remove={draft.id}
                    disabled={busy}
                    onClick={() => removeProfile(draft.draftKey)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {t('agyServiceProfiles.removeProfile')}
                  </Button>
                </div>

                <label className="flex items-center gap-2 text-xs font-semibold text-foreground">
                  <input
                    type="checkbox"
                    data-agy-profile-field="enabled"
                    checked={draft.enabled}
                    disabled={busy}
                    onChange={(event) => updateDraft(draft.draftKey, { enabled: event.target.checked })}
                  />
                  {t('agyServiceProfiles.enabled')}
                </label>

                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="block text-xs font-semibold text-foreground">
                    {t('agyServiceProfiles.profileId')}
                    <Input
                      value={draft.id}
                      className={`${fieldClass} mt-1.5`}
                      data-agy-profile-field="id"
                      disabled={busy}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="gateway-main"
                      onChange={(event) => updateDraft(draft.draftKey, { id: event.target.value })}
                    />
                  </label>
                  <label className="block text-xs font-semibold text-foreground">
                    {t('agyServiceProfiles.label')}
                    <Input
                      value={draft.label}
                      className={`${fieldClass} mt-1.5`}
                      data-agy-profile-field="label"
                      disabled={busy}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={t('agyServiceProfiles.labelPlaceholder')}
                      onChange={(event) => updateDraft(draft.draftKey, { label: event.target.value })}
                    />
                  </label>
                  <label className="block text-xs font-semibold text-foreground sm:col-span-2">
                    {t('agyServiceProfiles.baseUrl')}
                    <Input
                      value={draft.baseUrl}
                      className={`${fieldClass} mt-1.5`}
                      data-agy-profile-field="baseUrl"
                      disabled={busy}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder="https://gateway.example.test"
                      onChange={(event) => updateDraft(draft.draftKey, { baseUrl: event.target.value })}
                    />
                  </label>
                  <label className="block text-xs font-semibold text-foreground">
                    {t('agyServiceProfiles.wireProtocol')}
                    <Input
                      value={draft.wireProtocol}
                      className={`${fieldClass} mt-1.5`}
                      data-agy-profile-field="wireProtocol"
                      disabled
                      readOnly
                    />
                  </label>
                  <label className="block text-xs font-semibold text-foreground">
                    {t('agyServiceProfiles.secretFile')}
                    <Input
                      value={draft.secretFile}
                      className={`${fieldClass} mt-1.5`}
                      data-agy-profile-field="secretFile"
                      disabled={busy}
                      autoComplete="off"
                      spellCheck={false}
                      placeholder={t('agyServiceProfiles.secretFilePlaceholder')}
                      onChange={(event) => updateDraft(draft.draftKey, { secretFile: event.target.value })}
                    />
                  </label>
                  <label className="block text-xs font-semibold text-foreground sm:col-span-2">
                    {t('agyServiceProfiles.secret')}
                    <Input
                      type="password"
                      value={draft.secret}
                      className={`${fieldClass} mt-1.5`}
                      data-agy-profile-field="secret"
                      data-testid="agy-profile-secret"
                      disabled={busy}
                      autoComplete="new-password"
                      placeholder={saved?.secret.set === true
                        ? t('agyServiceProfiles.secretStoredPlaceholder')
                        : t('agyServiceProfiles.secretMissingPlaceholder')}
                      onChange={(event) => updateDraft(draft.draftKey, { secret: event.target.value })}
                    />
                    <span
                      className="mt-1 block text-[11px] font-normal text-muted-foreground"
                      data-testid="agy-profile-secret-set"
                    >
                      {saved?.secret.set === true
                        ? t('agyServiceProfiles.secretStored')
                        : t('agyServiceProfiles.secretMissing')}
                    </span>
                  </label>
                </div>
              </section>
            );
          })}
        </div>
      )}

      {reading !== null && drafts.length === 0 && (
        <p className="text-xs text-muted-foreground" data-agy-profiles-empty>
          {t('agyServiceProfiles.noProfiles')}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          className="rounded-xl"
          data-agy-profiles-add
          disabled={busy || reading === null}
          onClick={addProfile}
        >
          <Plus className="h-4 w-4" />
          {t('agyServiceProfiles.addGateway')}
        </Button>
        <Button
          type="button"
          className="rounded-xl"
          data-agy-profiles-save
          disabled={busy || reading === null}
          onClick={() => void save()}
        >
          {status === 'saving'
            ? <Loader2 className="h-4 w-4 animate-spin" />
            : <Save className="h-4 w-4" />}
          {t('agyServiceProfiles.save')}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="rounded-xl"
          data-agy-profiles-reload
          disabled={busy}
          onClick={() => void load()}
        >
          {t('agyServiceProfiles.reload')}
        </Button>
      </div>

      {error?.kind === 'conflict' && (
        <p role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {t('agyServiceProfiles.conflict')}
        </p>
      )}
      {error?.kind === 'save' && (
        <p role="alert" data-testid="agy-profiles-save-error" className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {t('agyServiceProfiles.saveError', { message: error.message })}
        </p>
      )}
    </div>
  );
}
