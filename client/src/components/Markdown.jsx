import { memo, useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import CodeBlock from "./CodeBlock.jsx";

// Stable references: react-markdown re-parses on every prop change, and this renders on every streamed token.
const remarkPlugins = [remarkGfm];
const rehypePlugins = [[rehypeHighlight, { detect: false, ignoreMissing: true }]];

/** Turns [1] markers into links that render as superscript citations (code fences are left untouched). */
function linkCitations(text, max) {
  return text
    .split(/(```[\s\S]*?(?:```|$))/g)
    .map((part, i) => (i % 2 ? part : part.replace(/\[(\d{1,2})\](?!\()/g, (m, n) => (Number(n) >= 1 && Number(n) <= max ? `[${n}](#cite-${n})` : m))))
    .join("");
}

const components = {
  // Raw HTML in model output is never rendered (react-markdown default) and javascript: URLs are stripped.
  a: ({ node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer nofollow" />,
  pre: CodeBlock,
  table: ({ node, ...props }) => (
    <div className="table-wrap" role="region" aria-label="Table" tabIndex={0}>
      <table {...props} />
    </div>
  ),
};

/** Renders GitHub-flavoured markdown, including partial markdown while a reply is still streaming. */
function Markdown({ children, sources }) {
  const count = sources?.length || 0;
  const comps = useMemo(() => {
    if (!count) return components;
    return {
      ...components,
      a: ({ node, href, children: kids, ...props }) => {
        const n = /^#cite-(\d+)$/.exec(href || "")?.[1];
        if (!n) return components.a({ node, href, children: kids, ...props });
        const s = sources.find((x) => x.n === Number(n));
        return (
          <sup className="cite" title={s ? `${s.name}${s.page ? `, page ${s.page}` : ""}` : undefined}>
            {n}
          </sup>
        );
      },
    };
  }, [count, sources]);
  const text = count ? linkCitations(children, count) : children;
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={comps}>
        {text}
      </ReactMarkdown>
    </div>
  );
}

export default memo(Markdown);
