// Model output is untrusted: react-markdown builds React elements and never injects raw HTML
// (no rehype-raw), unsafe URL schemes are dropped, links do not navigate and images are not
// loaded. The only HTML string is KaTeX output, rendered with `trust: false`. Deeply nested
// input overflows the stack of the parsers, hence the limits and the per-message boundary.
import katex from 'katex';
import { createContext, memo, useContext, useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { useLanguage } from '../i18n/use-language';
import { protectDollars, remarkRestoreDollars } from './dollars';
import { MessageBoundary, PlainText } from './message-boundary';

const MAX_MARKDOWN_CHARS = 100_000;
const MAX_MATH_CHARS = 5_000;
const MAX_MATH_DEPTH = 50;
/** 50 or more quote/list markers opening one line. */
const TOO_DEEP_BLOCKS = /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])[ \t])){50}/m;

function tooComplexMath(tex: string): boolean {
  if (tex.length > MAX_MATH_CHARS) return true;
  let depth = 0;
  for (const [token] of tex.matchAll(/\\[{}]|[{}]|\\(?:sqrt|frac|left)(?![a-zA-Z])/g)) {
    if (token === '}') depth--;
    else if (token === '{' || (token.length > 2 && token !== '\\frac')) depth++;
    if (depth > MAX_MATH_DEPTH) return true;
  }
  return false;
}

/** KaTeX HTML, or `null` if the formula cannot be rendered. */
function renderMath(tex: string, displayMode: boolean): string | null {
  if (tooComplexMath(tex)) return null;
  try {
    return katex.renderToString(tex, {
      displayMode,
      throwOnError: false,
      trust: false,
      strict: 'ignore',
      maxSize: 20,
      maxExpand: 500,
    });
  } catch {
    // `throwOnError: false` covers parse errors only, not a stack overflow.
    return null;
  }
}

/** The parsed source, for components that need to look at it. */
const Source = createContext('');

const Code: NonNullable<Components['code']> = ({ children, className, node }) => {
  const source = useContext(Source);
  const isMath = className?.split(' ').includes('language-math') ?? false;
  // `$$x$$` on one line is parsed as inline math; the source tells them apart.
  const offset = node?.position?.start.offset;
  const display =
    !className?.includes('math-inline') ||
    (offset !== undefined && source.startsWith('$$', offset));
  const tex = (typeof children === 'string' ? children : '').replace(/\n$/, '');
  const html = useMemo(() => (isMath ? renderMath(tex, display) : null), [isMath, tex, display]);
  if (!isMath) return <code className={className}>{children}</code>;
  if (html === null) return <code>{tex}</code>;
  return <span dangerouslySetInnerHTML={{ __html: html }} />;
};

// Module level: new component types per chunk would remount every formula while streaming.
const COMPONENTS: Components = {
  a: ({ children, href }) => (
    <span className="underline" title={href}>
      {children}
    </span>
  ),
  img: ({ alt }) => <span>{alt}</span>,
  pre: ({ children, node }) => {
    const child = node?.children[0];
    const classes = child?.type === 'element' ? child.properties['className'] : undefined;
    const isMath = Array.isArray(classes) && classes.includes('language-math');
    return isMath ? <>{children}</> : <pre>{children}</pre>;
  },
  code: Code,
};

const PLUGINS = [remarkGfm, remarkMath, remarkRestoreDollars];

function Rendered({ text }: { text: string }) {
  const { chat } = useLanguage().t;
  const source = protectDollars(text);
  return (
    <Source.Provider value={source}>
      <div className="tt-md">
        <ReactMarkdown
          remarkPlugins={PLUGINS}
          remarkRehypeOptions={{
            footnoteLabel: chat.footnotes,
            footnoteBackLabel: chat.backToText,
          }}
          components={COMPONENTS}
        >
          {source}
        </ReactMarkdown>
      </div>
    </Source.Provider>
  );
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  if (text.length > MAX_MARKDOWN_CHARS || TOO_DEEP_BLOCKS.test(text)) {
    return <PlainText text={text} />;
  }
  return (
    <MessageBoundary text={text}>
      <Rendered text={text} />
    </MessageBoundary>
  );
});
