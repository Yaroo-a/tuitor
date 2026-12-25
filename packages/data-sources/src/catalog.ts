// Series catalogue: data only. A new indicator, alias or country is a new entry here.
// Bindings are ordered: the first one that supports the country is the default; the others are
// used only when the request names their `source`, because they do not measure the same thing.
import type { Localized } from './series.js';

export interface CountryInfo {
  name: Localized;
  /** Code in the World Bank API. */
  worldbank: string;
}

export const COUNTRIES: Readonly<Record<string, CountryInfo>> = {
  UA: { name: { uk: 'Україна', en: 'Ukraine' }, worldbank: 'UKR' },
  US: { name: { uk: 'США', en: 'United States' }, worldbank: 'USA' },
  EU: { name: { uk: 'Європейський Союз', en: 'European Union' }, worldbank: 'EUU' },
};

interface BindingBase {
  countries: readonly string[];
  /** Overrides the indicator title when this binding quotes a different instrument. */
  title?: Localized;
  unit: Localized;
  note: Localized;
}

export type Binding = BindingBase &
  (
    | { source: 'worldbank'; code: string }
    | {
        source: 'fred';
        code: string;
        /** FRED `units` transformation: `lin` as is, `pc1` percent change from a year ago. */
        units: 'lin' | 'pc1';
      }
    | { source: 'nbu'; dataset: 'exchange'; code: string; currency: string; since: number }
    | { source: 'nbu'; dataset: 'key-rate'; code: string; since: number }
  );

export interface Indicator {
  id: string;
  title: Localized;
  /** Extra spellings that mean exactly this indicator (lowercase). */
  aliases: readonly string[];
  bindings: readonly Binding[];
}

const percent: Localized = { uk: '%', en: '%' };
const perYear: Localized = { uk: '% за рік', en: '% per year' };
const usd: Localized = { uk: 'дол. США (поточні)', en: 'current US$' };
const ALL = ['UA', 'US', 'EU'] as const;

export const INDICATORS: readonly Indicator[] = [
  {
    id: 'inflation',
    title: { uk: 'Інфляція (споживчі ціни)', en: 'Inflation (consumer prices)' },
    aliases: ['cpi', 'інфляція'],
    bindings: [
      {
        source: 'worldbank',
        code: 'FP.CPI.TOTL.ZG',
        countries: ALL,
        unit: perYear,
        note: {
          uk: 'Середньорічний ІСЦ до попереднього року. Не дорівнює інфляції «грудень до грудня», яку публікують НБУ та Держстат.',
          en: 'Annual average CPI against the previous year. Differs from December-on-December inflation.',
        },
      },
      {
        source: 'fred',
        code: 'CPIAUCSL',
        units: 'pc1',
        countries: ['US'],
        unit: perYear,
        note: {
          uk: 'Зміна середньорічного CPI-U (усі товари, сезонно скоригований) до попереднього року.',
          en: 'Change of the annual average CPI-U (all items, seasonally adjusted).',
        },
      },
    ],
  },
  {
    id: 'gdp',
    title: { uk: 'Номінальний ВВП', en: 'Nominal GDP' },
    aliases: ['ввп'],
    bindings: [
      {
        source: 'worldbank',
        code: 'NY.GDP.MKTP.CD',
        countries: ALL,
        unit: usd,
        note: {
          uk: 'ВВП у поточних цінах, перерахований у долари США.',
          en: 'GDP at current prices converted to US dollars.',
        },
      },
    ],
  },
  {
    id: 'gdp_growth',
    title: { uk: 'Зростання реального ВВП', en: 'Real GDP growth' },
    aliases: ['real_gdp_growth'],
    bindings: [
      {
        source: 'worldbank',
        code: 'NY.GDP.MKTP.KD.ZG',
        countries: ALL,
        unit: perYear,
        note: {
          uk: 'Річна зміна ВВП у постійних цінах.',
          en: 'Annual change of GDP at constant prices.',
        },
      },
      {
        source: 'fred',
        code: 'A191RL1A225NBEA',
        units: 'lin',
        countries: ['US'],
        unit: perYear,
        note: {
          uk: 'Реальний ВВП за оцінкою BEA, річна зміна.',
          en: 'Real GDP as estimated by BEA, annual change.',
        },
      },
    ],
  },
  {
    id: 'gdp_per_capita',
    title: { uk: 'ВВП на душу населення', en: 'GDP per capita' },
    aliases: [],
    bindings: [
      {
        source: 'worldbank',
        code: 'NY.GDP.PCAP.CD',
        countries: ALL,
        unit: usd,
        note: {
          uk: 'Номінальний ВВП на особу в доларах США.',
          en: 'Nominal GDP per person in US dollars.',
        },
      },
    ],
  },
  {
    id: 'unemployment',
    title: { uk: 'Безробіття', en: 'Unemployment' },
    aliases: ['unemployment_rate', 'безробіття'],
    bindings: [
      {
        source: 'worldbank',
        code: 'SL.UEM.TOTL.ZS',
        countries: ALL,
        unit: percent,
        note: {
          uk: 'Модельована оцінка МОП, % робочої сили. Може відрізнятися від національної статистики.',
          en: 'Modeled ILO estimate, % of the labor force. May differ from national statistics.',
        },
      },
      {
        source: 'fred',
        code: 'UNRATE',
        units: 'lin',
        countries: ['US'],
        unit: percent,
        note: {
          uk: 'Рівень безробіття за BLS (U-3), середнє місячних значень за рік.',
          en: 'BLS unemployment rate (U-3), annual average of monthly values.',
        },
      },
    ],
  },
  {
    id: 'policy_rate',
    title: { uk: 'Ключова процентна ставка', en: 'Policy interest rate' },
    aliases: ['key_rate', 'discount_rate'],
    bindings: [
      {
        source: 'nbu',
        dataset: 'key-rate',
        code: 'KEY_PolicyRate',
        since: 1992,
        countries: ['UA'],
        unit: percent,
        note: {
          uk: 'Облікова ставка НБУ: середнє денних значень за рік, а не значення на кінець року.',
          en: 'NBU key policy rate: average of daily values over the year, not the end-of-year value.',
        },
      },
      {
        source: 'fred',
        code: 'FEDFUNDS',
        units: 'lin',
        countries: ['US'],
        unit: percent,
        note: {
          uk: 'Фактична ставка федеральних фондів (не цільовий діапазон ФРС), середнє за рік.',
          en: 'Effective federal funds rate (not the Fed target range), annual average.',
        },
      },
      {
        source: 'fred',
        code: 'ECBDFR',
        units: 'lin',
        countries: ['EU'],
        unit: percent,
        note: {
          uk: 'Ставка депозитного механізму ЄЦБ (єврозона, не весь ЄС), середнє за рік.',
          en: 'ECB deposit facility rate (euro area, not the whole EU), annual average.',
        },
      },
    ],
  },
  {
    id: 'exchange_rate',
    title: { uk: 'Курс долара США', en: 'US dollar exchange rate' },
    aliases: ['usd_rate', 'usd_uah'],
    bindings: [
      {
        source: 'nbu',
        dataset: 'exchange',
        code: 'USD',
        currency: 'USD',
        since: 1996,
        countries: ['UA'],
        unit: { uk: 'грн за 1 дол. США', en: 'UAH per 1 USD' },
        note: {
          uk: 'Офіційний курс НБУ, середнє арифметичне денних значень за рік. Не ринковий курс.',
          en: 'Official NBU rate, average of daily values over the year. Not the market rate.',
        },
      },
      {
        source: 'fred',
        code: 'DEXUSEU',
        units: 'lin',
        countries: ['EU'],
        title: { uk: 'Курс євро (дол. США за 1 євро)', en: 'Euro exchange rate (USD per 1 EUR)' },
        unit: { uk: 'дол. США за 1 євро', en: 'USD per 1 EUR' },
        note: {
          uk: 'Курс євро (єврозона), середнє за рік. Напрямок котирування: долари за євро.',
          en: 'Euro exchange rate (euro area), annual average, quoted as dollars per euro.',
        },
      },
    ],
  },
  {
    id: 'exchange_rate_eur',
    title: { uk: 'Курс євро', en: 'Euro exchange rate' },
    aliases: ['eur_rate', 'eur_uah'],
    bindings: [
      {
        source: 'nbu',
        dataset: 'exchange',
        code: 'EUR',
        currency: 'EUR',
        since: 1999,
        countries: ['UA'],
        unit: { uk: 'грн за 1 євро', en: 'UAH per 1 EUR' },
        note: {
          uk: 'Офіційний курс НБУ, середнє арифметичне денних значень за рік.',
          en: 'Official NBU rate, average of daily values over the year.',
        },
      },
    ],
  },
];

/** Words that could mean several indicators: the caller has to choose. */
export const AMBIGUOUS_ALIASES: Readonly<Record<string, readonly string[]>> = {
  rate: ['policy_rate', 'exchange_rate', 'unemployment'],
  growth: ['gdp_growth', 'inflation'],
  gdp_rate: ['gdp', 'gdp_growth'],
};
