import Markdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { openUrl } from "@tauri-apps/plugin-opener";
import "./MarkdownPreview.css";

type Props = {
  text: string;
  fontSize: number;
  textAlignment: "left" | "justify";
};

export default function MarkdownPreview({ text, fontSize, textAlignment }: Props) {
  return (
    <article className="markdown-preview" style={{ fontSize, textAlign: textAlignment }}>
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm, remarkBreaks]}
        components={{
          table: ({ children }) => (
            <div className="markdown-table-scroll" role="region" aria-label="Markdown table" tabIndex={0}>
              <table>{children}</table>
            </div>
          ),
          a: ({ href, children }) => {
            if (!href || !/^(https?:|mailto:)/i.test(href)) return <>{children}</>;
            const label = typeof children === "string" ? children.trim() : children;
            return (
              <a
                href={href}
                onClick={(event) => {
                  event.preventDefault();
                  void openUrl(href).catch(() => undefined);
                }}
              >
                {label || href}
              </a>
            );
          },
          img: ({ alt }) => <>{alt}</>,
        }}
      >
        {text}
      </Markdown>
    </article>
  );
}
