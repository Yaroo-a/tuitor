// Environment of the agent process: a small allowlist of the app's own variables plus the
// provider's `env` from config. Never the whole parent environment: when the app runs inside
// another agent (or a dev shell), the parent carries that agent's variables
// (ANTHROPIC_BASE_URL, CLAUDE_CODE_*, session tokens), which would redirect or confuse the
// agent we start (ADR 0002, review of SPIKE-02).
//
// Deliberately NOT inherited: proxy and TLS trust variables (HTTPS_PROXY, HTTP_PROXY,
// NO_PROXY, SSL_CERT_FILE, NODE_EXTRA_CA_CERTS, ...). Behind a corporate proxy or with a
// custom CA they must be set in the provider's `env` in app config, so the choice is explicit.

const ALLOWED_ENV_RE =
  /^(PATH|Path|HOME|USER|LOGNAME|SHELL|LANG|LANGUAGE|LC_[A-Z_]+|TERM|TZ|TMPDIR|TEMP|TMP|XDG_[A-Z_]+|DBUS_SESSION_BUS_ADDRESS|SystemRoot|SYSTEMROOT|windir|APPDATA|LOCALAPPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH|ComSpec|PATHEXT|ProgramData|ProgramFiles|ProgramFiles\(x86\)|CommonProgramFiles)$/;

/** True if a parent variable of this name is passed to the agent. */
export function isAllowedAgentEnvName(name: string): boolean {
  return ALLOWED_ENV_RE.test(name);
}

/**
 * Builds the agent environment from `parent` (normally `process.env`) and the provider's own
 * variables. Provider variables win over inherited ones.
 */
export function buildAgentEnv(
  parent: Readonly<Record<string, string | undefined>>,
  providerEnv: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(parent)) {
    if (value !== undefined && isAllowedAgentEnvName(name)) env[name] = value;
  }
  return { ...env, ...providerEnv };
}
