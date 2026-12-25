import type { DataSourceKind } from '@tutor/contracts';
import {
  AMBIGUOUS_ALIASES,
  COUNTRIES,
  INDICATORS,
  type Binding,
  type Indicator,
} from './catalog.js';
import { DataSourceError } from './errors.js';

export function resolveIndicator(name: string, catalog: readonly Indicator[] = INDICATORS) {
  const wanted = name.trim().toLowerCase();
  const found = catalog.filter((i) => i.id === wanted || i.aliases.includes(wanted));
  if (found.length === 1) return found[0]!;
  const options =
    found.length > 1
      ? found.map((i) => i.id)
      : Object.hasOwn(AMBIGUOUS_ALIASES, wanted)
        ? AMBIGUOUS_ALIASES[wanted]
        : undefined;
  if (options) {
    throw new DataSourceError(
      'ambiguous_series',
      `"${wanted}" is ambiguous; use one of: ${options.join(', ')}.`,
    );
  }
  throw new DataSourceError(
    'unknown_series',
    `Unknown series; available: ${catalog.map((i) => i.id).join(', ')}.`,
  );
}

export function resolveBinding(
  indicator: Indicator,
  country: string,
  source?: DataSourceKind,
): Binding {
  const forCountry = indicator.bindings.filter(
    (b) => Object.hasOwn(COUNTRIES, country) && b.countries.includes(country),
  );
  if (forCountry.length === 0) {
    throw new DataSourceError(
      'unsupported_country',
      `"${indicator.id}" is not available for ${country}.`,
    );
  }
  const binding = source ? forCountry.find((b) => b.source === source) : forCountry[0];
  if (!binding) {
    throw new DataSourceError(
      'unsupported_source',
      `"${indicator.id}" for ${country} has no data from ${source}.`,
    );
  }
  return binding;
}
