/**
 * The test-only fake provider package.
 *
 * Nothing in the product imports this directory: its only inbound edges are
 * `server/modules/providers/tests/fixtures/fake-provider/`, which registers it
 * into the registry through the test-only seam. That is what keeps the package
 * a leaf (AC-394's new-directory rule) and keeps "production never shows it"
 * a property of what imports it rather than a runtime filter.
 */
export {
  FAKE_PREDEFINED_MODELS,
  FAKE_PROVIDER_DESCRIPTOR,
  FAKE_PROVIDER_ID,
  FAKE_TRANSCRIPT_ROWS,
  readFakeTranscriptRow,
  type FakeProviderDescriptor,
  type FakeTranscriptRow,
} from './fake.fixtures.js';
export { createFakeProvider, FakeProvider } from './fake.provider.js';
