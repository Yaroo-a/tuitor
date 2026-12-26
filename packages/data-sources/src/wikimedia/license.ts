// Allow-list of free licences. Anything not listed (including a missing licence) is rejected.
export interface FreeLicense {
  name: string;
  url: string | null;
  /** BY licences may not be used without naming the author. */
  requiresAuthor: boolean;
}

const VERSIONS = ['1.0', '2.0', '2.5', '3.0', '4.0'];

const LICENSES = new Map<string, FreeLicense>([
  ['pd', { name: 'Public domain', url: null, requiresAuthor: false }],
  [
    'cc0',
    {
      name: 'CC0 1.0',
      url: 'https://creativecommons.org/publicdomain/zero/1.0/',
      requiresAuthor: false,
    },
  ],
  ...VERSIONS.flatMap((v): [string, FreeLicense][] =>
    ['by', 'by-sa'].map((kind) => [
      `cc-${kind}-${v}`,
      {
        name: `CC ${kind.toUpperCase()} ${v}`,
        url: `https://creativecommons.org/licenses/${kind}/${v}/`,
        requiresAuthor: true,
      },
    ]),
  ),
]);

const SEPARATORS = /[\s_\p{Pd}\u2212]+/gu;
const RESTRICTIVE_LABEL =
  /\b(nc|nd)\b|fair ?use|non ?free|non ?commercial|\bno ?deriv(?:ative)?s?\b/i;

export function freeLicense(code: string | undefined, shortName = ''): FreeLicense | undefined {
  // A contradicting label wins over the machine code.
  const normalized = shortName.replace(SEPARATORS, ' ');
  if (RESTRICTIVE_LABEL.test(normalized)) return undefined;
  return code ? LICENSES.get(code.trim().toLowerCase()) : undefined;
}
