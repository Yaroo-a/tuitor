// Named scenarios of the testkit fake agent used by the agent-bridge integration tests.
import type { ScenarioInput } from '@tutor/testkit';

type Turns = NonNullable<ScenarioInput['turns']>;
type Steps = Turns[number]['steps'];

const ours = {
  do: 'tool',
  name: 'board_add_text',
  input: { frameId: 'f1' },
  call: 'emulate',
} as const;

const chat: Steps = [
  { do: 'think', text: 'Plan the answer.' },
  { do: 'say', text: 'Hello, ' },
  ours,
  { ...ours, server: 'other-server', foreign: true },
  { do: 'usage', used: 3700, size: 1_000_000 },
  { do: 'title', title: 'Fake lesson' },
  { do: 'say', text: 'world.' },
];

const oneTurn = (steps: Steps): ScenarioInput => ({ turns: [{ steps }] });

const orgError = {
  code: -32603,
  message: 'Internal error',
  data: { startupFailureReason: 'org_config_required_unavailable' },
};

const quotaPools = [
  {
    poolId: 'plan',
    meters: [
      { meterId: 'five_hour', usedPercent: 12, resetsAt: '2026-12-21T18:00:00Z', status: 'ok' },
      { meterId: 'seven_day', usedPercent: 80, status: 'warning' },
    ],
  },
  { poolId: 'extra_usage', state: 'unavailable', meters: [] },
];

export const SCENARIOS = {
  chat: oneTurn(chat),
  'auto-mode': { session: { startMode: 'auto' }, turns: [{ steps: chat }] },
  // The missing `default` mode is produced by the probe preload.
  'no-default-mode': oneTurn(chat),
  'no-modes': { session: { startMode: null } },
  'init-hang': { session: { hangOnInitialize: true } },
  'no-image': { session: { imagePrompts: false } },
  auth: { session: { newError: { code: -32000, message: 'Authentication required' } } },
  'org-retry': { session: { newError: { ...orgError, times: 2 } } },
  'org-always': { session: { newError: orgError } },
  quota: { session: { quotaOnStart: quotaPools } },
  cancel: oneTurn([{ do: 'say', text: 'thinking...' }, { do: 'hang' }]),
  hang: oneTurn([{ do: 'hang', ignoreCancel: true, ignoreSigterm: true }]),
  crash: oneTurn([
    { do: 'say', text: 'about to crash' },
    { do: 'crash', exitCode: 3 },
  ]),
  'prompt-error': oneTurn([
    { do: 'fail', code: -32603, message: 'Quota exceeded for model: resource exhausted' },
  ]),
  'prompt-auth': oneTurn([{ do: 'fail', code: -32000, message: 'Authentication required' }]),
} satisfies Record<string, ScenarioInput>;

export type ScenarioName = keyof typeof SCENARIOS;
