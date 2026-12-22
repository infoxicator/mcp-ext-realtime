import { Mic, Pause, Play, RefreshCw, Volume2, VolumeX, X } from "lucide-react";
import { acceptsMicrophone, type SourceState } from "./sources";

interface LiveBarProps {
  state: SourceState;
  /** What arrived so far, such as "video". */
  receiving: string[];
  /** What the selected model gets unless it is paused. */
  sharedWithModel: string;
  sharing: boolean;
  /** False while only an App is shown. */
  modelInUse: boolean;
  hasAudio: boolean;
  soundOn: boolean;
  onSharingChange: (sharing: boolean) => void;
  onSoundChange: (on: boolean) => void;
  onStopMicrophone: () => void;
  onReopen: () => void;
  /** From state only to a connection. */
  onConnect: () => void;
  onClose: () => void;
}

/** Always visible while anything is received or sent, with a way to stop each part. */
export function LiveBar({
  state, receiving, sharedWithModel, sharing, modelInUse, hasAudio, soundOn, onSharingChange, onSoundChange, onStopMicrophone, onReopen, onConnect, onClose,
}: LiveBarProps) {
  if (state.status === "idle") return null;
  const { source, server } = state;
  return (
    <section className="live-bar" aria-label="Live connection">
      <span className={`status-dot ${state.status === "ended" ? "error" : state.status}`} aria-hidden="true" />
      <p role="status">
        <strong>{source.title}</strong> <span className="muted">{server.name}</span>{" "}
        {state.status === "connecting" && "Connecting…"}
        {state.status === "open" && !state.connection && <button type="button" className="button secondary" onClick={onConnect}>Connect</button>}
        {state.status === "ended" && `${state.reason}.`}
        {state.status === "open" && (receiving.length ? `Receiving ${receiving.join(", ")}.` : state.connection ? "Connected. Nothing received yet." : "Nothing received yet.")}
        {state.status === "open" && !state.connection && " No live connection."}
      </p>
      <div className="button-row">
        {state.status === "open" && (
          <>
            {state.sendingMicrophone
              ? <button type="button" className="button live-sending" onClick={onStopMicrophone}><Mic size={14} /> Sending your microphone · Stop</button>
              : state.connection && acceptsMicrophone(source) &&
                <button type="button" className="button quiet" title="Connects again" onClick={onReopen}><Mic size={14} /> Send microphone</button>}
            {hasAudio && (
              <button type="button" className="button quiet" aria-pressed={soundOn} onClick={() => onSoundChange(!soundOn)}>
                {soundOn ? <Volume2 size={14} /> : <VolumeX size={14} />} {soundOn ? "Sound on" : "Sound off"}
              </button>
            )}
          </>
        )}
        {state.status !== "ended" && modelInUse && (
          <button type="button" className={`button ${sharing ? "secondary" : "model-paused"}`}
            title={sharing ? "The model gets no video, audio, state or tool results from this server until you resume. You still see everything."
              : "The model gets nothing from this server. You still see everything."}
            onClick={() => onSharingChange(!sharing)}>
            {sharing ? <Pause size={14} /> : <Play size={14} />}
            {sharing ? `Model gets ${sharedWithModel} · Pause` : "Model paused, only you see this · Resume"}
          </button>
        )}
        {state.status === "ended" && <button type="button" className="button secondary" onClick={onReopen}><RefreshCw size={14} /> Reopen</button>}
        <button type="button" className="button quiet" onClick={onClose}><X size={14} /> {state.status === "ended" ? "Dismiss" : state.status === "open" && !state.connection ? "Stop" : "Disconnect"}</button>
      </div>
    </section>
  );
}
