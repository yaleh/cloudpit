import { createFakeProvider, FAKE_PROVIDER_ID } from '@/modules/providers/list/fake/index.js';
import { providerRegistry } from '@/modules/providers/provider.registry.js';
import { providerCapabilitiesService } from '@/modules/providers/services/provider-capabilities.service.js';

/**
 * The ONE registration point for the fake provider.
 *
 * A test imports this module, calls {@link installFakeProviderFixture} and the
 * fixture is reachable through the same registry the product resolves against.
 * The product never imports this module (it lives under `tests/`), so the
 * registration is unreachable from a production entry point — the seam is
 * inert, not filter-based.
 *
 * The capability declaration is made here rather than in the adapter because
 * the capability matrix is the providers module's: a non-union provider states
 * its lifecycle facts through `declareRuntimeProviderCapabilities`, the same
 * call the debug agent's construction path uses.
 */
export type FakeProviderFixture = {
  /** The registered instance, for direct facet assertions. */
  provider: ReturnType<typeof providerRegistry.resolveProvider>;
  /** Removes the registry row again; idempotent. */
  unregister: () => void;
};

export function installFakeProviderFixture(): FakeProviderFixture {
  const unregister = providerRegistry.registerTestProvider(createFakeProvider());

  providerCapabilitiesService.declareRuntimeProviderCapabilities({
    provider: FAKE_PROVIDER_ID,
    // The fake mounts no host driver, so it is served by the default per-run
    // wrapper and may never be created as a resident or multiplexed host.
    lifecycleModes: ['per-run'],
    defaultLifecycleMode: 'per-run',
    multiplexedHost: false,
  });

  return {
    provider: providerRegistry.resolveProvider(FAKE_PROVIDER_ID),
    unregister,
  };
}
