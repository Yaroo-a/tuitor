// Which addresses from a course are worth keeping, in what form, and which are the same.
import { SourceLinkUrl } from '@tutor/contracts';
import { withoutSecrets } from './secrets.js';

/** Longer ones are refused by the contract as well. */
const MAX_RAW_CHARS = 4096;

/** Two words that are as long as an id mean a list and a channel. */
const VIDEO_ID_RE = /^(?!videoseries$|live_stream$)[\w-]{11}$/;
const plainHost = (url: URL): string =>
  url.host
    .toLowerCase()
    .replace(/^(?:www|m)\./, '')
    .replace(/\.(?=:|$)/, '');

const isYoutube = (url: URL): boolean => /^youtube(?:-nocookie)?\.com$/.test(plainHost(url));

/** Id of the YouTube video behind any form of its address. */
function youtubeId(url: URL): string | undefined {
  const host = plainHost(url);
  const [, first, second] = url.pathname.split('/');
  let id: string | null | undefined;
  if (host === 'youtu.be') id = first;
  else if (isYoutube(url)) {
    id = first === 'watch' ? url.searchParams.get('v') : undefined;
    if (/^(?:embed|shorts|live|v)$/.test(first ?? '')) id = second;
  }
  return id && VIDEO_ID_RE.test(id) ? id : undefined;
}

export interface CleanLink {
  readonly url: string;
  /** Equal for two addresses of the same page. */
  readonly page: string;
  /** Differs when only the cut out part told two pages apart. May have a secret: never stored. */
  readonly uncutPage: string;
}

/** A clean http(s) address without credentials and secrets, or `undefined`. */
export const cleanUrl = (raw: string): string | undefined => cleanLink(raw)?.url;

export function cleanLink(raw: string): CleanLink | undefined {
  const whole = (address: string): CleanLink => {
    const page = pageKey(address);
    return { url: address, page, uncutPage: page };
  };
  if (raw.length > MAX_RAW_CHARS) return undefined;
  const text = raw.replace(/[\t\n\r]/g, '').trim();
  // A relative address leads into Moodle itself.
  if (!/^(?:https?:)?\/\//i.test(text)) return undefined;
  const url = URL.parse(text, 'https://relative.invalid');
  if (!url || url.username !== '' || url.password !== '') return undefined;
  const id = youtubeId(url);
  if (id !== undefined && /^\/(?:embed|v)\//.test(url.pathname)) {
    // The address of a player is not a page to open.
    return whole(`https://www.youtube.com/watch?v=${id}`);
  }
  const list = url.searchParams.get('list');
  if (
    /^\/embed\/videoseries\/?$/.test(url.pathname) &&
    isYoutube(url) &&
    /^[\w-]+$/.test(list ?? '')
  ) {
    return whole(`https://www.youtube.com/playlist?list=${list!}`);
  }
  const checked = SourceLinkUrl.safeParse(withoutSecrets(url));
  return checked.success ? { ...whole(checked.data), uncutPage: pageKey(url.href) } : undefined;
}

/** Equal for two addresses of the same page. Takes a result of `cleanUrl`. */
export function pageKey(address: string): string {
  const url = new URL(address);
  const id = youtubeId(url);
  if (id !== undefined) return `youtube:${id}`;
  // `#part` is a place on the page, but `#/part` and `#a=b` may be a page of its own.
  const hash = /[/!=]/.test(url.hash) ? url.hash : '';
  return `${plainHost(url)}${url.pathname.replace(/\/$/, '')}${url.search}${hash}`;
}

/** Whether an address belongs to the Moodle at `moodleUrl`: its pages need the site's own login. */
export function isInside(address: string, moodleUrl: string): boolean {
  const url = new URL(address);
  const site = new URL(moodleUrl);
  const plainPath = ({ pathname }: URL) => {
    try {
      return decodeURIComponent(pathname).toLowerCase();
    } catch {
      return pathname.toLowerCase();
    }
  };
  const base = plainPath(site).replace(/\/+$/, '');
  return plainHost(url) === plainHost(site) && `${plainPath(url)}/`.startsWith(`${base}/`);
}
