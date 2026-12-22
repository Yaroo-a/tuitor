// Provider registry: picks the provider named by app config and builds its `AgentProvider`.
// Commands come only from `ProviderConfig` (contract); nothing here hardcodes a CLI path.
// Switching provider = changing config (`selected` and/or the `providers` map); there is no
// other switch (no environment variable, no auto-detection fallback to another provider).
//
// Loading and validating the whole app config is SHELL-02 / CONTRACT-02; this module only takes
// the provider part of it.
import { PROVIDER_IDS, ProviderId, type ProviderConfig } from '@tutor/contracts';
import type { z } from 'zod';
import { AgentBridgeError } from './errors.js';
import { assertSupportedProvider, DEFAULT_PROVIDER_ID } from './profiles.js';
import { AcpAgentProvider, type AcpProviderOptions } from './provider.js';

/** Provider configs by id, as in app config. The key must match `config.id`. */
export type ProviderConfigMap = Readonly<
  Partial<Record<ProviderId, z.input<typeof ProviderConfig>>>
>;

export interface ProviderSelection {
  /** Provider chosen in app config. Default `antigravity` (`agy acp`). */
  readonly selected?: ProviderId | undefined;
  readonly providers: ProviderConfigMap;
}

export type CreateProviderOptions = ProviderSelection & Omit<AcpProviderOptions, 'config'>;

/** Id of the provider that `selection` resolves to (validated, supported in M1). */
export function selectedProviderId(selection: ProviderSelection): ProviderId {
  const raw: unknown = selection.selected ?? DEFAULT_PROVIDER_ID;
  const parsed = ProviderId.safeParse(raw);
  if (!parsed.success) {
    throw new AgentBridgeError(
      'config_invalid',
      `unknown provider "${String(raw)}"; expected one of ${PROVIDER_IDS.join(', ')}`,
    );
  }
  assertSupportedProvider(parsed.data);
  return parsed.data;
}

/** Builds the `AgentProvider` selected by app config. Spawns nothing. */
export function createAgentProvider(options: CreateProviderOptions): AcpAgentProvider {
  const { selected, providers, ...rest } = options;
  const id = selectedProviderId({ selected, providers });
  const config = providers[id];
  if (config === undefined) {
    throw new AgentBridgeError(
      'config_invalid',
      `provider "${id}" is selected but has no command in the provider settings`,
      { providerId: id },
    );
  }
  if (config.id !== id) {
    throw new AgentBridgeError(
      'config_invalid',
      `provider settings under "${id}" describe "${String(config.id)}"`,
      { providerId: id },
    );
  }
  return new AcpAgentProvider({ ...rest, config });
}
