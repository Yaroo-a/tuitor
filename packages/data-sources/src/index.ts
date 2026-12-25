// @tutor/data-sources — data-ingest: World Bank, FRED, NBU series and Wikimedia Commons images.
import { MemorySeriesStore, type SeriesStore } from './cache.js';
import type { Indicator } from './catalog.js';
import { defaultDeps, type HttpDeps } from './http.js';
import { createImageSearch } from './image-service.js';
import { createSeriesService } from './series-service.js';
import { downloadImage, type FreeImage } from './wikimedia/index.js';

export {
  MemorySeriesStore,
  SqliteSeriesStore,
  type SeriesStore,
  type SqlDatabase,
} from './cache.js';
export {
  AMBIGUOUS_ALIASES,
  COUNTRIES,
  INDICATORS,
  type Binding,
  type CountryInfo,
  type Indicator,
} from './catalog.js';
export { DataSourceError, type DataSourceErrorCode } from './errors.js';
export type { FetchLike, HttpDeps } from './http.js';
export type { ImageSearchResult } from './image-service.js';
export { resolveBinding, resolveIndicator } from './resolve.js';
export { SeriesRequest, type Localized, type Series, type SeriesPoint } from './series.js';
export type { SeriesOptions } from './series-service.js';
export type { FreeImage, ImageData } from './wikimedia/index.js';

export interface DataSourcesOptions {
  /** `new SqliteSeriesStore(db)` in the app; memory by default. */
  store?: SeriesStore;
  catalog?: readonly Indicator[];
  http?: HttpDeps;
  now?: () => Date;
}

export function createDataSources(options: DataSourcesOptions = {}) {
  const http = options.http ?? defaultDeps;
  const now = options.now ?? (() => new Date());
  return {
    getSeries: createSeriesService({
      http,
      now,
      store: options.store ?? new MemorySeriesStore(),
      catalog: options.catalog,
    }),
    searchImages: createImageSearch({ http, now }),
    downloadImage: (image: FreeImage, opts: { signal?: AbortSignal } = {}) =>
      downloadImage(image.url, http, opts.signal),
  };
}

export type DataSources = ReturnType<typeof createDataSources>;
