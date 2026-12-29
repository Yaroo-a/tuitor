// Which addresses from a course are worth keeping, in what form, and which are the same.
import { SourceLinkUrl } from '@tutor/contracts';

// Names of parameters that let their holder in: tokens, passwords, sessions, signatures.
const SECRET_NAME_RE =
  /(?:^|[-_.[])(?:(?:ws|private|access|auth|id|refresh|security|csrf|user)?token|sess(?:ion)?(?:key|id)?|phpsessid|jsessionid|moodlesession|sid|jwt|secret|clientsecret|api[-_]?key|password|passwd|passcode|pass|pwd|signature|sig|credential)\]?$/i;

const hasSecret = (query: string): boolean =>
  [...new URLSearchParams(query).keys()].some((name) => SECRET_NAME_RE.test(name));

/** The address without what would let its holder in as somebody. `url` is changed. */
function dropSecrets(url: URL): void {
  // Only when there is something to drop: writing the parameters back changes how they look.
  if (hasSecret(url.search)) {
    for (const name of [...url.searchParams.keys()]) {
      if (SECRET_NAME_RE.test(name)) url.searchParams.delete(name);
    }
  }
  if (hasSecret(url.hash.replace(/^#(?:[^?]*\?)?/, ''))) url.hash = '';
  url.pathname = url.pathname.replace(/;(?:jsessionid|phpsessid|sid)=[^/;]*/gi, '');
}

const VIDEO_ID_RE = /^[\w-]{11}$/;
const plainHost = (url: URL): string => url.host.toLowerCase().replace(/^(?:www|m)\./, '');

/** Id of the YouTube video behind any form of its address. */
function youtubeId(url: URL): string | undefined {
  const host = plainHost(url);
  const [, first, second] = url.pathname.split('/');
  let id: string | null | undefined;
  if (host === 'youtu.be') id = first;
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = first === 'watch' ? url.searchParams.get('v') : undefined;
    if (/^(?:embed|shorts|live|v)$/.test(first ?? '')) id = second;
  }
  return id && VIDEO_ID_RE.test(id) ? id : undefined;
}

/** A clean http(s) address without credentials and secrets, or `undefined`. */
export function cleanUrl(raw: string): string | undefined {
  const text = raw.replace(/[\t\n\r]/g, '').trim();
  // A relative address leads into Moodle itself.
  if (!/^(?:https?:)?\/\//i.test(text)) return undefined;
  const url = URL.parse(text, 'https://relative.invalid');
  if (!url) return undefined;
  dropSecrets(url);
  const id = youtubeId(url);
  if (id !== undefined && /^\/(?:embed|v)\//.test(url.pathname)) {
    // The address of a player is not a page to open.
    return `https://www.youtube.com/watch?v=${id}`;
  }
  const checked = SourceLinkUrl.safeParse(url.href);
  return checked.success ? checked.data : undefined;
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
  const base = site.pathname.replace(/\/+$/, '').toLowerCase();
  return (
    plainHost(url) === plainHost(site) && `${url.pathname.toLowerCase()}/`.startsWith(`${base}/`)
  );
}
