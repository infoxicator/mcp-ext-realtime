import { useLayoutEffect, useRef } from "react";
import type { ConsentRequest } from "./sources";

/** Asks before the host connects a source for the model, and separately before it sends the microphone. */
export function ConsentDialog({ request, modelInUse, onAnswer }: { request: ConsentRequest; modelInUse: boolean; onAnswer: (agreed: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const { kind, server, source, params } = request;
  const wanted = Object.entries(params ?? {}).map(([name, value]) => `${name}: ${typeof value === "string" ? value : JSON.stringify(value)}`).join(", ").slice(0, 200);
  const receives = [...new Set(source.media?.flatMap((media) => media.direction === "server-to-host" ? [media.kind] : []))];

  useLayoutEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  return (
    <dialog ref={ref} className="consent" aria-labelledby="consent-title"
      onCancel={(event) => { event.preventDefault(); onAnswer(false); }}>
      <h2 id="consent-title">{kind === "connect" ? `Connect to “${source.title}”?` : kind === "follow" ? `Follow “${source.title}”?` : `Send your microphone to “${source.title}”?`}</h2>
      <p className="muted">{server.name} · {server.url}</p>
      {wanted && <p><strong>{wanted}</strong></p>}
      <p>{kind === "connect"
        ? `You will receive live ${new Intl.ListFormat("en").format([...receives, "state"])} from this server${modelInUse ? " and share it with the model" : ""}. You can stop at any time.`
        : kind === "follow"
        ? `The host will receive live ${new Intl.ListFormat("en").format(receives.length ? receives : ["data"])} from this server and keep the last 30 seconds, so that the model can look back. You can stop at any time, and what was kept is then deleted.`
        : "The server will hear everything your microphone picks up until you stop it. The source also works without it."}</p>
      <div className="button-row">
        <button type="button" className="button secondary" autoFocus onClick={() => onAnswer(false)}>Not now</button>
        <button type="button" className="button consent-agree" onClick={() => onAnswer(true)}>
          {kind === "connect" ? "Connect" : kind === "follow" ? "Follow" : "Send microphone"}
        </button>
      </div>
    </dialog>
  );
}
