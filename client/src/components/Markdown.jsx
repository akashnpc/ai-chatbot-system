import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import CodeBlock from "./CodeBlock.jsx";

// Stable references: react-markdown re-parses on every prop change, and this renders on every streamed token.
const remarkPlugins = [remarkGfm];
const rehypePlugins = [[rehypeHighlight, { detect: false, ignoreMissing: true }]];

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
function Markdown({ children }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
        {children}
      </ReactMarkdown>
    </div>
  );
}

export default memo(Markdown);
