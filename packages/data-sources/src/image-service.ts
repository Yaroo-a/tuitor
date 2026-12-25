import { z } from 'zod';
import { allowsStaleFallback, DataSourceError } from './errors.js';
import type { HttpDeps } from './http.js';
import { SingleFlight } from './single-flight.js';
import { searchCommons, type FreeImage } from './wikimedia/index.js';

export const IMAGE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 100;
const Query = z.string().trim().min(1).max(200);

export interface ImageSearchResult {
  images: FreeImage[];
  fetchedAt: string;
  stale: boolean;
}

/** The search cache lives in memory: the database schema has no table for it. */
export function createImageSearch(deps: { http: HttpDeps; now: () => Date }) {
  const cache = new Map<string, { images: FreeImage[]; fetchedAt: string }>();
  const flights = new SingleFlight<{ images: FreeImage[]; fetchedAt: string }>();

  return async function searchImages(
    query: string,
    options: { signal?: AbortSignal | undefined } = {},
  ): Promise<ImageSearchResult> {
    const parsed = Query.safeParse(query);
    if (!parsed.success) throw new DataSourceError('invalid_request', 'Invalid image query.');
    const key = parsed.data.replace(/\s+/g, ' ');

    const cached = cache.get(key);
    if (cached && deps.now().getTime() - Date.parse(cached.fetchedAt) < IMAGE_TTL_MS) {
      return { ...cached, stale: false };
    }
    try {
      const fresh = await flights.run(key, options.signal, async (signal) => {
        const images = await searchCommons(key, deps.http, signal);
        const entry = { images, fetchedAt: deps.now().toISOString() };
        cache.delete(key);
        cache.set(key, entry);
        if (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value!);
        return entry;
      });
      return { ...fresh, stale: false };
    } catch (error) {
      if (!cached || !allowsStaleFallback(error)) throw error;
      return { ...cached, stale: true };
    }
  };
}
