// Environment of the agent process: `buildAgentEnv` from the contract (allowlist of the app's
// own variables, deny-by-pattern for secrets, plus the provider's `env` from config).
//
// The contract matches names case-sensitively; on Windows variable names are case-insensitive
// (`Path`, `PATH`, `path` are the same variable), so the bridge maps each parent name onto the
// allowlist's spelling first (ADR 0009, «Наслідки»).
import { AGENT_ENV_ALLOWLIST, buildAgentEnv } from '@tutor/contracts';

const CANONICAL_BY_UPPER: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  // The first spelling wins (`PATH` before `Path`, `SystemRoot` before `SYSTEMROOT`).
  for (const name of AGENT_ENV_ALLOWLIST) {
    const upper = name.toUpperCase();
    if (!map.has(upper)) map.set(upper, name);
  }
  return map;
})();

/**
 * Windows only: renames parent variables to the allowlist's spelling (`path` -> `PATH`).
 * Other platforms are case-sensitive and the parent env is returned unchanged.
 */
export function normalizeParentEnv(
  parent: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): Record<string, string | undefined> {
  if (platform !== 'win32') return { ...parent };
  const out: Record<string, string | undefined> = {};
  for (const [name, value] of Object.entries(parent)) {
    const canonical = CANONICAL_BY_UPPER.get(name.toUpperCase()) ?? name;
    if (out[canonical] === undefined) out[canonical] = value;
  }
  return out;
}

/** Environment for the agent process: allowlisted parent variables plus the provider `env`. */
export function agentEnv(
  parent: Readonly<Record<string, string | undefined>>,
  providerEnv: Readonly<Record<string, string>> | undefined,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  return buildAgentEnv(normalizeParentEnv(parent, platform), providerEnv);
}
