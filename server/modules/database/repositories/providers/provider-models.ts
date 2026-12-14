import { getConnection } from '@/modules/database/core/index.js';
import type {
  CustomProviderModelEffort,
  CustomProviderModelInput,
  CustomProviderModelRecord,
  LLMProvider,
  ProviderModelConfig,
} from '@/shared/types.js';

type CustomProviderModelRow = {
  id: number;
  provider: LLMProvider;
  model_id: string;
  model_name: string;
  sort_order: number;
  config_json: string | null;
  effort_values: string | null;
  effort_default: string | null;
};

/**
 * Decodes the two effort columns. A malformed JSON value, a non-array, a
 * non-string entry or an empty array reads as "no declaration" — one bad row
 * must not take the whole catalog down.
 */
const decodeEffort = (
  valuesJson: string | null,
  defaultValue: string | null,
): CustomProviderModelEffort | null => {
  if (valuesJson === null) {
    return null;
  }
  try {
    const parsed = JSON.parse(valuesJson) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return null;
    }
    if (!parsed.every((value): value is string => typeof value === 'string')) {
      return null;
    }
    return defaultValue === null ? { values: parsed } : { values: parsed, default: defaultValue };
  } catch {
    return null;
  }
};

const encodeEffortValues = (effort: CustomProviderModelEffort | null): string | null => (
  effort === null ? null : JSON.stringify(effort.values)
);

const toCustomProviderModelRecord = (
  row: CustomProviderModelRow,
): CustomProviderModelRecord => ({
  recordId: row.id,
  provider: row.provider,
  modelId: row.model_id,
  model: row.model_name,
  sortOrder: row.sort_order,
  config: row.config_json ? (JSON.parse(row.config_json) as ProviderModelConfig) : null,
  effort: decodeEffort(row.effort_values, row.effort_default),
});

const readCustomProviderModelRow = (
  provider: LLMProvider,
  recordId: number,
): CustomProviderModelRow | null => {
  const row = getConnection().prepare(`
    SELECT id, provider, model_id, model_name, sort_order, config_json, effort_values, effort_default
    FROM provider_models
    WHERE provider = ? AND id = ?
  `).get(provider, recordId) as CustomProviderModelRow | undefined;

  return row ?? null;
};

/**
 * Custom provider-model persistence API consumed by the Providers module.
 *
 * Every row in this repository is user-created. Predefined models are owned by
 * provider adapters and never enter this table. Model-id changes are propagated
 * to stored sessions, while deletion replaces affected session selections with
 * the predefined default supplied by the Providers service.
 */
export const providerModelsDb = {
  listCustomProviderModels(provider: LLMProvider): CustomProviderModelRecord[] {
    const rows = getConnection().prepare(`
      SELECT id, provider, model_id, model_name, sort_order, config_json, effort_values, effort_default
      FROM provider_models
      WHERE provider = ?
      ORDER BY sort_order ASC, lower(model_name) ASC, id ASC
    `).all(provider) as CustomProviderModelRow[];

    return rows.map(toCustomProviderModelRecord);
  },

  getCustomProviderModel(
    provider: LLMProvider,
    recordId: number,
  ): CustomProviderModelRecord | null {
    const row = readCustomProviderModelRow(provider, recordId);
    return row ? toCustomProviderModelRecord(row) : null;
  },

  findCustomProviderModelByModelId(
    provider: LLMProvider,
    modelId: string,
  ): CustomProviderModelRecord | null {
    const row = getConnection().prepare(`
      SELECT id, provider, model_id, model_name, sort_order, config_json, effort_values, effort_default
      FROM provider_models
      WHERE provider = ? AND model_id = ?
    `).get(provider, modelId) as CustomProviderModelRow | undefined;

    return row ? toCustomProviderModelRecord(row) : null;
  },

  createCustomProviderModel(
    provider: LLMProvider,
    input: CustomProviderModelInput,
  ): CustomProviderModelRecord {
    const db = getConnection();
    const nextOrder = db.prepare(`
      SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order
      FROM provider_models
      WHERE provider = ?
    `).get(provider) as { next_order: number };

    const result = db.prepare(`
      INSERT INTO provider_models (
        provider, model_id, model_name, sort_order, config_json, effort_values, effort_default
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      provider,
      input.id,
      input.model,
      nextOrder.next_order,
      input.config ? JSON.stringify(input.config) : null,
      encodeEffortValues(input.effort ?? null),
      input.effort?.default ?? null,
    );

    const row = readCustomProviderModelRow(provider, Number(result.lastInsertRowid));
    if (!row) {
      throw new Error('Created provider model could not be read back.');
    }

    return toCustomProviderModelRecord(row);
  },

  updateCustomProviderModel(
    provider: LLMProvider,
    recordId: number,
    input: CustomProviderModelInput,
  ): CustomProviderModelRecord | null {
    const db = getConnection();
    const update = db.transaction(() => {
      const previous = readCustomProviderModelRow(provider, recordId);
      if (!previous) {
        return null;
      }

      const effort = input.effort ?? null;
      db.prepare(`
        UPDATE provider_models
        SET model_id = ?, model_name = ?,
            config_json = CASE WHEN ? THEN ? ELSE config_json END,
            effort_values = CASE WHEN ? THEN ? ELSE effort_values END,
            effort_default = CASE WHEN ? THEN ? ELSE effort_default END,
            updated_at = CURRENT_TIMESTAMP
        WHERE provider = ? AND id = ?
      `).run(
        input.id,
        input.model,
        input.config === undefined ? 0 : 1,
        input.config ? JSON.stringify(input.config) : null,
        input.effort === undefined ? 0 : 1,
        encodeEffortValues(effort),
        input.effort === undefined ? 0 : 1,
        effort?.default ?? null,
        provider,
        recordId,
      );

      if (previous.model_id !== input.id) {
        db.prepare(`
          UPDATE sessions
          SET model = ?, updated_at = CURRENT_TIMESTAMP
          WHERE provider = ? AND model = ?
        `).run(input.id, provider, previous.model_id);
      }

      return readCustomProviderModelRow(provider, recordId);
    });

    const row = update();
    return row ? toCustomProviderModelRecord(row) : null;
  },

  deleteCustomProviderModel(
    provider: LLMProvider,
    recordId: number,
    fallbackModelId: string,
  ): CustomProviderModelRecord | null {
    const db = getConnection();
    const remove = db.transaction(() => {
      const row = readCustomProviderModelRow(provider, recordId);
      if (!row) {
        return null;
      }

      // The effort is cleared alongside the model because it was chosen for the
      // deleted model; replaced sessions resume on the fallback model's default.
      db.prepare(`
        UPDATE sessions
        SET model = ?, effort = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE provider = ? AND model = ?
      `).run(fallbackModelId, provider, row.model_id);

      db.prepare(`
        DELETE FROM provider_models
        WHERE provider = ? AND id = ?
      `).run(provider, recordId);

      return row;
    });

    const row = remove();
    return row ? toCustomProviderModelRecord(row) : null;
  },
};
