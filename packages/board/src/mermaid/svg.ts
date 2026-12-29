// Mermaid's SVG → a self-contained picture (BOARD-11). It is only ever shown as an image, where a
// browser runs no script and loads nothing; the checks here do not rely on that.
import { mermaidError } from './source';

export interface MermaidSvg {
  readonly svg: string;
  readonly width: number;
  readonly height: number;
}

/** A frame of the board shows about 512 px: wider pictures are scaled down past reading. */
export const MAX_SVG_WIDTH = 1_000;
export const MAX_SVG_HEIGHT = 4_000;
export const MAX_SVG_CHARS = 1_000_000;

const SVG_NS = 'http://www.w3.org/2000/svg';
const ELEMENTS: ReadonlySet<string> = new Set(
  (
    'svg g defs style title desc path rect circle ellipse line polyline polygon text tspan marker ' +
    'linearGradient radialGradient stop clipPath mask pattern symbol use filter feDropShadow'
  ).split(' '),
);
const OUTSIDE_URL = /url\s*\((?!\s*["']?#)/i;

const unsafe = () =>
  mermaidError('unsafe', 'this diagram cannot be shown safely (HTML in labels?).');

/** CSS may point at parts of the same picture only. */
export const isSafeCss = (css: string): boolean =>
  !OUTSIDE_URL.test(css) && !/@import|@font-face|expression\s*\(|\\|javascript:/i.test(css);

function clean(node: Element): void {
  for (const child of [...node.children]) {
    if (child.namespaceURI !== SVG_NS) throw unsafe();
    if (child.localName === 'a') {
      // A link in a picture leads nowhere: keep what it wraps.
      clean(child);
      child.replaceWith(...child.childNodes);
      continue;
    }
    if (!ELEMENTS.has(child.localName)) throw unsafe();
    if (child.localName === 'style' && !isSafeCss(child.textContent)) throw unsafe();
    clean(child);
  }
  for (const { name, value, localName } of [...node.attributes]) {
    const outside = (localName === 'href' || localName === 'src') && !value.startsWith('#');
    const namespace = name === 'xmlns' || name.startsWith('xmlns:');
    if (/^on/i.test(localName) || outside || (!namespace && !isSafeCss(value))) {
      node.removeAttribute(name);
    }
  }
}

/** `fontCss` holds the `@font-face` rules: an image cannot use the fonts of the page. */
export function sealSvg(raw: string, fontCss: string): MermaidSvg {
  if (raw.length > MAX_SVG_CHARS) {
    throw mermaidError('too_large', 'the picture is too large; split the diagram.');
  }
  // Mermaid serializes as HTML, where these are not closed or not known to XML.
  const xml = raw.replaceAll('&nbsp;', '&#160;').replace(/<br\s*>/gi, '<br/>');
  const doc = new DOMParser().parseFromString(xml, 'image/svg+xml');
  const root = doc.documentElement;
  if (root.localName !== 'svg' || doc.getElementsByTagName('parsererror').length > 0) {
    throw unsafe();
  }
  clean(root);

  const box = (root.getAttribute('viewBox') ?? '')
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  const [, , w = NaN, h = NaN] = box;
  if (box.length !== 4 || !box.every(Number.isFinite) || w <= 0 || h <= 0) {
    throw mermaidError('syntax', 'the diagram is empty.');
  }
  if (w > MAX_SVG_WIDTH || h > MAX_SVG_HEIGHT) {
    throw mermaidError(
      'too_large',
      `the picture is ${Math.ceil(w)}x${Math.ceil(h)}, at most ${MAX_SVG_WIDTH}x${MAX_SVG_HEIGHT} ` +
        'stays readable; use fewer or shorter parts, or lay it out from top to bottom.',
    );
  }
  const width = Math.ceil(w);
  const height = Math.ceil(h);
  root.removeAttribute('style');
  root.setAttribute('width', String(width));
  root.setAttribute('height', String(height));
  const own = doc.createElementNS(SVG_NS, 'style');
  // An animated edge would make every snapshot another picture.
  // Labels on lines get an opaque ground: Mermaid lets the line show through.
  own.textContent =
    `${fontCss}*{animation:none!important}` +
    '.edgeLabel rect,.relationshipLabelBox{fill:#fff!important;opacity:1!important}';
  root.prepend(own);
  return { svg: new XMLSerializer().serializeToString(root), width, height };
}
