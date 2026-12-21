import { useLayoutEffect, useRef } from "react";
import type { ModelFeedEntry } from "./model-bridge";

export function mergeModelFeed(entries: ModelFeedEntry[], entry: ModelFeedEntry): ModelFeedEntry[] {
  if (!entries.some((item) => item.id === entry.id)) return [...entries, entry].slice(-80);
  return entries.map((item) => item.id === entry.id ? { ...item, text: entry.text } : item);
}

export function ModelFeed({ entries }: { entries: ModelFeedEntry[] }) {
  const feedRef = useRef<HTMLDivElement>(null);
  const followTail = useRef(true);

  useLayoutEffect(() => {
    const feed = feedRef.current;
    if (feed && followTail.current) feed.scrollTop = feed.scrollHeight;
  }, [entries]);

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
      {entries.map((item) => (
        <div key={item.id} className={`feed-item ${item.role}`}>
          <div className="feed-meta">
            <span>{item.role === "user" ? "You" : item.role === "model" ? "Assistant" : item.role}</span>
            <span>{new Date(item.timestamp).toLocaleTimeString()}</span>
          </div>
          <div className="feed-text">{item.text}</div>
        </div>
      ))}
    </div>
  );
}
