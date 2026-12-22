// Model output is untrusted: react-markdown builds React elements and never injects raw HTML
// (no rehype-raw), unsafe URL schemes are dropped, links do not navigate and images are not
// loaded. The only HTML string is KaTeX output, rendered with `trust: false`.
import katex from 'katex';
import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';

function renderMath(tex: string, displayMode: boolean): string {
  return katex.renderToString(tex, {
    displayMode,
    throwOnError: false,
    trust: false,
    strict: 'ignore',
    maxSize: 20,
    maxExpand: 500,
  });
}

function components(source: string): Components {
  return {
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
    code: ({ children, className, node }) => {
      if (!className?.split(' ').includes('language-math')) {
        return <code className={className}>{children}</code>;
      }
      // `$$x$$` on one line is parsed as inline math; the source tells them apart.
      const offset = node?.position?.start.offset;
      const display =
        !className.includes('math-inline') ||
        (offset !== undefined && source.startsWith('$$', offset));
      const tex = (typeof children === 'string' ? children : '').replace(/\n$/, '');
      return <span dangerouslySetInnerHTML={{ __html: renderMath(tex, display) }} />;
    },
  };
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="tt-md">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} components={components(text)}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
