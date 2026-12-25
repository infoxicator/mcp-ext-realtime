import type { StateWay } from "@mcp-realtime/state-compare";
import { AUTOMATIC_INTERVAL_MS, isCallProvider, modelModes, type ModelProviderKind } from "./model-bridge";

export const modelLabels = {
  "openai-agent": { full: "OpenAI Agent", short: "OpenAI", vision: "Frames + live state", group: "agents" },
  "anthropic-agent": { full: "Anthropic Claude", short: "Claude", vision: "Frames + live state", group: "agents" },
  "gemini-agent": { full: "Gemini Agent", short: "Gemini", vision: "Frames + live state", group: "agents" },
  "gemini-live-ws": { full: "Gemini Live", short: "Gemini Live", vision: "Voice + 1 fps video", group: "live" },
  "openai-astra-webrtc": { full: "GPT-6.3 Astra Live", short: "Astra Live", vision: "Voice + Video", group: "live" },
  "mock-astra": { full: "Mock (no key, not a model)", short: "Mock", vision: "Repeats the live state, needs no key", group: "local" },
} satisfies Record<ModelProviderKind, { full: string; short: string; vision: string; group: "agents" | "live" | "local" }>;

export const providerModelPresets: Partial<Record<ModelProviderKind, readonly string[]>> = {
  "openai-agent": ["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6.1-sol"],
  "anthropic-agent": ["claude-opus-5-6", "claude-sonnet-4-5"],
  "gemini-agent": ["gemini-4-neon", "gemini-2.5-pro", "gemini-2.5-flash"],
  "gemini-live-ws": ["gemini-4-live"],
  "openai-astra-webrtc": ["gpt-6.3-astra", "gpt-6.2-sol"],
};

export function activeModelLabel(provider: ModelProviderKind, customModel: string): string {
  const short = modelLabels[provider].short;
  if (provider === "mock-astra") return short;
  const chosen = customModel.trim() || modelModes[provider].model;
  return chosen ? `${short} · ${chosen}` : short;
}

interface ModelSettingsProps {
  provider: ModelProviderKind;
  apiKey: string;
  apiKeyLabel: string;
  model: string;
  serverKeyReady: boolean;
  callLocked: boolean;
  missingCallKey: boolean;
  enableMic: boolean;
  autoReact: boolean;
  autoIntervalMs: number;
  stateWay: StateWay;
  onStateWayChange: (way: StateWay) => void;
  onProviderChange: (provider: ModelProviderKind) => void;
  onKeyChange: (apiKey: string) => void;
  onModelChange: (model: string) => void;
  onActivateLive: () => void;
  onEnableMicChange: (enable: boolean) => void;
  onAutoReactChange: (enable: boolean) => void;
  onAutoIntervalChange: (intervalMs: number) => void;
  onClearChat: () => void;
}

export function ModelSettings({
  provider, apiKey, apiKeyLabel, model, serverKeyReady, callLocked, missingCallKey,
  enableMic, autoReact, autoIntervalMs, stateWay, onStateWayChange, onProviderChange, onKeyChange, onModelChange, onActivateLive,
  onEnableMicChange, onAutoReactChange, onAutoIntervalChange, onClearChat,
}: ModelSettingsProps) {
  const isAstra = provider === "openai-astra-webrtc";
  const isGeminiLive = provider === "gemini-live-ws";
  const keyEntered = Boolean(apiKey.trim());
  const hint = missingCallKey
    ? `Enter your ${isGeminiLive ? "Gemini" : "OpenAI"} API key to start a call.`
    : isGeminiLive ? "Gemini Live requires a browser API key." : null;

  return (
    <>
      <h2>Settings</h2>
      <label className="settings-field">
        <span>Model</span>
        <select
          value={provider}
          disabled={callLocked}
          data-autofocus={!missingCallKey && !callLocked ? "" : undefined}
          onChange={(event) => onProviderChange(event.target.value as ModelProviderKind)}
        >
          {(Object.keys(modelLabels) as ModelProviderKind[]).map((id) => (
            <option key={id} value={id}>{modelLabels[id].full}</option>
          ))}
        </select>
      </label>
      <label className="settings-field">
        <span className="field-heading">
          {apiKeyLabel}
          <span className={`key-state ${keyEntered || serverKeyReady ? "ready" : ""}`}>
            {keyEntered ? "Key ready" : serverKeyReady ? "Server key ready" : "Enter key"}
          </span>
        </span>
        <input
          type="password"
          autoComplete="off"
          value={apiKey}
          disabled={callLocked}
          data-autofocus={missingCallKey ? "" : undefined}
          aria-describedby={hint ? "settings-key-hint" : undefined}
          onChange={(event) => onKeyChange(event.target.value)}
          onBlur={onActivateLive}
          placeholder={isGeminiLive ? "Browser API key" : "API key"}
        />
        {hint && <span id="settings-key-hint" className="field-hint">{hint}</span>}
      </label>
      {modelModes[provider].provider && (
        <label className="settings-field">
          <span className="field-heading">
            {isAstra ? "Delegation model" : "Model ID"}
            <span className="muted">Optional</span>
          </span>
          <input
            value={model}
            disabled={callLocked}
            onChange={(event) => onModelChange(event.target.value)}
            onBlur={onActivateLive}
            placeholder={modelModes[provider].model}
          />
        </label>
      )}
      <label className="settings-field">
        <span>Live state for the model</span>
        <select value={stateWay} aria-describedby="settings-state-hint" onChange={(event) => onStateWayChange(event.target.value as StateWay)}>
          <option value="resource">Subscribed resource</option>
          <option value="observations">Observations on the connection</option>
        </select>
        <span id="settings-state-hint" className="muted">If a source offers only the other one, the host uses that.</span>
      </label>
      <div className="settings-options">
        {isCallProvider(provider) && (
          <label className="option-toggle">
            <input type="checkbox" checked={enableMic} disabled={callLocked} onChange={(event) => onEnableMicChange(event.target.checked)} />
            Enable Mic
          </label>
        )}
        <label className="option-toggle">
          <input type="checkbox" checked={autoReact} onChange={(event) => onAutoReactChange(event.target.checked)} />
          Let live changes start a turn
        </label>
        {autoReact && !isGeminiLive && (
          <label className="settings-field">
            <span>How often</span>
            <select value={autoIntervalMs} aria-describedby="settings-often-hint" onChange={(event) => onAutoIntervalChange(Number(event.target.value))}>
              <option value={AUTOMATIC_INTERVAL_MS}>At most every 10 seconds</option>
              <option value={3_000}>At most every 3 seconds</option>
              <option value={0}>One after another, while it changes</option>
            </select>
            <span id="settings-often-hint" className="muted">Each turn is a request to the model. What you type{isAstra && " or say"} interrupts it.</span>
          </label>
        )}
        <button type="button" className="button quiet clear-chat" onClick={onClearChat}>Clear chat</button>
      </div>
    </>
  );
}
