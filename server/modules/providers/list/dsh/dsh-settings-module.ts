import { createDshSettingsOperations } from './dsh-settings-operations.js';
import { createDshSettingsRouter, createDshUserSettingsRouter } from './dsh-settings-routes.js';
import { createDshSettingsSource, type DshSettingsSourceOptions } from './dsh-settings-service.js';

export function createDshSettingsModule(options: DshSettingsSourceOptions = {}) {
  const source = createDshSettingsSource(options);
  const operations = createDshSettingsOperations(source);
  return { source, operations, routes: createDshSettingsRouter(operations) };
}

export function createDshSettingsRoutes(options: {
  homeDir?: string;
  onProfileSaved?: (userId: number) => void | Promise<void>;
} = {}) {
  return createDshUserSettingsRouter(options);
}
