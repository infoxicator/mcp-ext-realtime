import { modelModes, type ModelProviderKind } from "./model-bridge";

export const modelLabels = {
  "openai-astra-webrtc": { full: "GPT-6.3 Astra WebRTC", short: "Astra Live" },
  "openai-agent": { full: "OpenAI Agent", short: "OpenAI" },
  "anthropic-agent": { full: "Anthropic Claude Agent", short: "Claude" },
  "gemini-agent": { full: "Gemini Agent", short: "Gemini" },
  "gemini-live-ws": { full: "Gemini Live WebSocket", short: "Gemini Live" },
  "mock-astra": { full: "Mock Astra", short: "Mock" },
} satisfies Record<ModelProviderKind, { full: string; short: string }>;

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
  onProviderChange: (provider: ModelProviderKind) => void;
  onKeyChange: (apiKey: string) => void;
  onModelChange: (model: string) => void;
  onActivateLive: () => void;
  onEnableMicChange: (enable: boolean) => void;
  onAutoReactChange: (enable: boolean) => void;
  onClearChat: () => void;
}

export function ModelSettings({
  provider, apiKey, apiKeyLabel, model, serverKeyReady, callLocked, missingCallKey,
  enableMic, autoReact, onProviderChange, onKeyChange, onModelChange, onActivateLive,
  onEnableMicChange, onAutoReactChange, onClearChat,
}: ModelSettingsProps) {
  const isAstra = provider === "openai-astra-webrtc";
  const isGeminiLive = provider === "gemini-live-ws";
  const keyEntered = Boolean(apiKey.trim());
  const hint = missingCallKey
    ? "Enter your OpenAI API key to start a call."
    : isGeminiLive ? "Gemini Live requires a browser API key." : null;

  return (
    <>
      <h2>Settings</h2>
      <label className="settings-field">
        <span>Model Bridge</span>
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
            {isAstra ? "Delegation model" : "Model"}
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
      <div className="settings-options">
        {isAstra && (
          <label className="option-toggle">
            <input type="checkbox" checked={enableMic} disabled={callLocked} onChange={(event) => onEnableMicChange(event.target.checked)} />
            Enable Mic
          </label>
        )}
        <label className="option-toggle">
          <input type="checkbox" checked={autoReact} onChange={(event) => onAutoReactChange(event.target.checked)} />
          Auto-react
        </label>
        <button type="button" className="button quiet clear-chat" onClick={onClearChat}>Clear Chat</button>
      </div>
    </>
  );
}
