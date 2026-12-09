import { Fragment, useLayoutEffect, useRef, type RefObject } from "react";

type Props = {
  text: string;
  matches: { start: number; end: number }[];
  activeIndex: number;
  fontSize: number;
  textAlignment: "left" | "justify";
  viewRef: RefObject<HTMLDivElement | null>;
  onCaretClick: (offset: number) => void;
};

export default function LocalSearchView({
  text, matches, activeIndex, fontSize, textAlignment, viewRef, onCaretClick,
}: Props) {
  const matchRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const view = viewRef.current;
    const highlight = matchRef.current;
    if (!view || !highlight) return;
    function revealMatch() {
      if (!view || !highlight) return;
      const bounds = view.getBoundingClientRect();
      const matchBounds = highlight.getBoundingClientRect();
      view.scrollTop += matchBounds.top - bounds.top - view.clientTop
        - (view.clientHeight - matchBounds.height) / 2;
    }

    const frame = requestAnimationFrame(revealMatch);
    const resize = new ResizeObserver(revealMatch);
    resize.observe(view);
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
    };
  }, [text, matches, activeIndex, fontSize, textAlignment, viewRef]);

  return (
    <div
      ref={viewRef}
      className="writing-editor local-search-view"
      aria-label="Searchable note text"
      style={{ fontSize, textAlign: textAlignment }}
      onClick={(event) => {
        const view = event.currentTarget;
        const position = document.caretPositionFromPoint?.(event.clientX, event.clientY);
        const range = position ? null : document.caretRangeFromPoint?.(event.clientX, event.clientY);
        const node = position?.offsetNode ?? range?.startContainer;
        const offset = position?.offset ?? range?.startOffset;
        if (!node || offset === undefined || !view.contains(node)) return;
        const prefix = document.createRange();
        prefix.selectNodeContents(view);
        prefix.setEnd(node, offset);
        onCaretClick(prefix.toString().length);
      }}
    >
      {matches.map((match, index) => (
        <Fragment key={match.start}>
          {text.slice(matches[index - 1]?.end ?? 0, match.start)}
          <mark
            ref={index === activeIndex ? matchRef : undefined}
            className={index === activeIndex ? "active-match" : undefined}
          >
            {text.slice(match.start, match.end)}
          </mark>
        </Fragment>
      ))}
      {text.slice(matches[matches.length - 1]?.end ?? 0)}
    </div>
  );
}
