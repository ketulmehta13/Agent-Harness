import ReactMarkdown, { type Components } from "react-markdown";
import { cn } from "@/lib/utils";

// Model output is untrusted: react-markdown never renders raw HTML (no rehype-raw), and its default
// urlTransform drops javascript: and other unsafe link targets. Links open in a new tab.
const components: Components = {
  p: ({ node: _n, ...p }) => <p className="my-2 first:mt-0 last:mb-0" {...p} />,
  ul: ({ node: _n, ...p }) => <ul className="my-2 list-disc space-y-1 pl-5" {...p} />,
  ol: ({ node: _n, ...p }) => <ol className="my-2 list-decimal space-y-1 pl-5" {...p} />,
  h1: ({ node: _n, ...p }) => <h3 className="mt-3 mb-1 font-semibold" {...p} />,
  h2: ({ node: _n, ...p }) => <h3 className="mt-3 mb-1 font-semibold" {...p} />,
  h3: ({ node: _n, ...p }) => <h4 className="mt-3 mb-1 font-semibold" {...p} />,
  a: ({ node: _n, ...p }) => <a className="text-primary underline underline-offset-2" target="_blank" rel="noopener noreferrer" {...p} />,
  blockquote: ({ node: _n, ...p }) => <blockquote className="my-2 border-l-2 pl-3 text-muted-foreground" {...p} />,
  pre: ({ node: _n, ...p }) => (
    <pre className="my-2 max-h-80 overflow-auto rounded-md bg-muted/60 px-3 py-2 font-mono text-xs leading-relaxed [&>code]:bg-transparent [&>code]:p-0" {...p} />
  ),
  code: ({ node: _n, className, ...p }) => <code className={cn("rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]", className)} {...p} />,
};

/** Renders agent-written markdown (final answers, send_to_user messages). */
export function Markdown({ text, className }: { text: string; className?: string }) {
  return (
    <div className={cn("break-words", className)}>
      <ReactMarkdown components={components}>{text}</ReactMarkdown>
    </div>
  );
}
