import { readProviderRegistryPort } from '@/shared/ports/provider-registry.port.js';
import type { ProviderCommand, ProviderCommandListOptions } from '@/shared/types.js';

/**
 * Reads the commands a provider's runtime advertises for its slash menu.
 *
 * The facet is optional: providers whose commands are discovered from disk
 * (skills) mount none, and a provider whose resident runtime has not answered
 * yet contributes no entries. Both are the normal cases, so they answer an
 * empty list rather than an error — the composer merges this result
 * unconditionally with its built-in, skill and custom rows.
 */
export const providerCommandsService = {
  async listProviderCommands(
    providerName: string,
    options?: ProviderCommandListOptions,
  ): Promise<ProviderCommand[]> {
    const provider = readProviderRegistryPort().resolveProvider(providerName);
    const facet = provider.commands;
    if (!facet) {
      return [];
    }
    return facet.listCommands(options);
  },
};
