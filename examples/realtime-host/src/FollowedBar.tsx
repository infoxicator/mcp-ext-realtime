import { X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { describeSound } from "../../cross-server-watch/src/sound";
import type { Followed } from "./followed";
import { KEEP_MS } from "./followed";

/** Always visible while the host follows anything for the model, with a way to stop each source. */
export function FollowedBar({ followed, onStop }: { followed: Followed[]; onStop: (name: string) => void }) {
  if (!followed.length) return null;
  return (
    <section className="followed-bar" aria-label="Followed sources">
      <p className="muted">The host follows these for the model and keeps the last {KEEP_MS / 1000} seconds.</p>
      <div className="followed-list">
        {followed.map((one) => (
          <article key={one.name} className="followed-source">
            <Preview followed={one} />
            <div>
              <strong>{one.source.title}</strong>
              <small className="muted"><span className={`status-dot ${one.status === "live" ? "open" : one.status === "connecting" ? "connecting" : "error"}`} aria-hidden="true" /> {one.server.name} · {one.status}</small>
            </div>
            <button type="button" className="button icon-button quiet" aria-label={`Stop following ${one.source.title}`} title="Stop, and delete what was kept" onClick={() => onStop(one.name)}>
              <X size={14} aria-hidden="true" />
            </button>
          </article>
        ))}
      </div>
    </section>
  );
}

function Preview({ followed: { stream, history, source } }: { followed: Followed }) {
  const [reading, setReading] = useState("");
  useEffect(() => {
    let shownAt = 0;
    return history.onItem((item) => {
      if (Date.now() - shownAt < 200) return;
      if (item.kind === "samples") setReading(`${Math.max(...item.values)} ${item.unit}`);
      else if (item.kind === "sound") {
        const [part] = describeSound(item.pcm, item.rate, item.pcm.length / item.rate * 1000 - 1);
        if (part) setReading(`${part.levelDb} dB, ${part.toneHz} Hz`);
      } else return;
      shownAt = Date.now();
    });
  }, [history]);
  const bind = useCallback((video: HTMLVideoElement | null) => {
    if (!video) return;
    video.srcObject = stream;
    if (stream) void video.play().catch(() => {});
    return () => { video.srcObject = null; };
  }, [stream]);
  if (stream?.getVideoTracks().length) return <video ref={bind} autoPlay muted playsInline aria-label={source.title} />;
  return <output className="followed-reading">{reading || "…"}</output>;
}
