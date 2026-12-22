import { Eye, EyeOff, Mic, RefreshCw, Volume2, VolumeX, X } from "lucide-react";
import { acceptsMicrophone, type SourceState } from "./sources";

interface LiveBarProps {
  state: SourceState;
  /** What arrived so far, such as "video". */
  receiving: string[];
  /** What the selected model gets while sharing is on. */
  sharedWithModel: string;
  sharing: boolean;
  hasAudio: boolean;
  soundOn: boolean;
  onSharingChange: (sharing: boolean) => void;
  onSoundChange: (on: boolean) => void;
  onStopMicrophone: () => void;
  onReopen: () => void;
  onClose: () => void;
}

/** Always visible while anything is received or sent, with a way to stop each part. */
export function LiveBar({
  state, receiving, sharedWithModel, sharing, hasAudio, soundOn, onSharingChange, onSoundChange, onStopMicrophone, onReopen, onClose,
}: LiveBarProps) {
  if (state.status === "idle") return null;
  const { source, server } = state;
  return (
    <section className="live-bar" aria-label="Live connection">
      <span className={`status-dot ${state.status === "ended" ? "error" : state.status}`} aria-hidden="true" />
      <p role="status">
        <strong>{source.title}</strong> <span className="muted">{server.name}</span>{" "}
        {state.status === "connecting" && "Connecting…"}
        {state.status === "ended" && `${state.reason}.`}
        {state.status === "open" && (receiving.length ? `Receiving ${receiving.join(", ")}.` : "Connected. Nothing received yet.")}
      </p>
      <div className="button-row">
        {state.status === "open" && (
          <>
            {state.sendingMicrophone
              ? <button type="button" className="button live-sending" onClick={onStopMicrophone}><Mic size={14} /> Sending your microphone · Stop</button>
              : acceptsMicrophone(source) &&
                <button type="button" className="button quiet" title="Connects again" onClick={onReopen}><Mic size={14} /> Send microphone</button>}
            {hasAudio && (
              <button type="button" className="button quiet" aria-pressed={soundOn} onClick={() => onSoundChange(!soundOn)}>
                {soundOn ? <Volume2 size={14} /> : <VolumeX size={14} />} {soundOn ? "Sound on" : "Sound off"}
              </button>
            )}
            <button type="button" className="button quiet" aria-pressed={sharing} onClick={() => onSharingChange(!sharing)}>
              {sharing ? <Eye size={14} /> : <EyeOff size={14} />}
              {sharing ? `Model gets ${sharedWithModel} · Stop` : "Not shared with the model · Share"}
            </button>
          </>
        )}
        {state.status === "ended" && <button type="button" className="button secondary" onClick={onReopen}><RefreshCw size={14} /> Reopen</button>}
        <button type="button" className="button quiet" onClick={onClose}><X size={14} /> {state.status === "ended" ? "Dismiss" : "Disconnect"}</button>
      </div>
    </section>
  );
}
