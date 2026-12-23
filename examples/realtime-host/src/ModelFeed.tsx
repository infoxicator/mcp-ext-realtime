import { Activity, Radio } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import type { ModelFeedEntry } from "./model-bridge";

export function mergeModelFeed(entries: ModelFeedEntry[], entry: ModelFeedEntry): ModelFeedEntry[] {
  if (!entries.some((item) => item.id === entry.id)) return [...entries, entry].slice(-80);
  return entries.map((item) => item.id === entry.id ? { ...item, text: entry.text, content: entry.content ?? item.content } : item);
}

export function ModelFeed({ entries, visible = true, emptyTitle, emptyMessage }: {
  entries: ModelFeedEntry[];
  visible?: boolean;
  emptyTitle?: string;
  emptyMessage?: string;
}) {
  const feedRef = useRef<HTMLDivElement>(null);
  const followTail = useRef(true);

  useLayoutEffect(() => {
    const feed = feedRef.current;
    if (feed && visible && followTail.current) feed.scrollTop = feed.scrollHeight;
  }, [entries, visible]);

  return (
    <div
      className="model-feed"
      ref={feedRef}
      role="log"
      aria-label="Call transcript and model activity"
      onScroll={({ currentTarget: feed }) => {
        followTail.current = feed.scrollHeight - feed.clientHeight - feed.scrollTop < 24;
      }}
    >
      {entries.length === 0 && emptyTitle && (
        <div className="conversation-empty">
          <span className="conversation-mark"><Radio size={23} strokeWidth={1.6} aria-hidden="true" /></span>
          <h1>{emptyTitle}</h1>
          {emptyMessage && <p>{emptyMessage}</p>}
        </div>
      )}
      {entries.map((item) => {
        if (item.role === "received") {
          return (
            <details key={item.id} className="feed-item received">
              <summary>{item.text}</summary>
              {item.content?.map((block, index) => block.type === "text"
                ? <pre key={index}>{block.text}</pre>
                : <img key={index} src={`data:${block.mimeType};base64,${block.data}`} alt="Image the model received" />)}
            </details>
          );
        }
        const isMessage = item.role === "user" || item.role === "model";
        return (
          <div key={item.id} className={`feed-item ${item.role}`} role="article" aria-label={item.role === "user" ? "You" : item.role === "model" ? "Assistant" : item.role}
            title={isMessage ? undefined : item.text}>
            {!isMessage && <Activity size={13} aria-hidden="true" />}
            <div className="feed-text">{item.text}</div>
          </div>
        );
      })}
    </div>
  );
}
