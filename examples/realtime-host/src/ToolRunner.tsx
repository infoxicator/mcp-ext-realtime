import type { Tool } from "@modelcontextprotocol/client";
import { Play } from "lucide-react";
import { useState } from "react";
import type { ToolResult } from "./McpInspector";

type Schema = { type?: string | string[]; default?: unknown; enum?: unknown[]; properties?: Record<string, Schema>; required?: string[]; examples?: unknown[]; minimum?: number; anyOf?: Schema[] };

/** A value to start from, so that the person sees what a tool wants. */
function example(schema: Schema): unknown {
  if (schema.default !== undefined) return schema.default;
  if (schema.examples?.length) return schema.examples[0];
  if (schema.enum?.length) return schema.enum[0];
  if (schema.anyOf?.length) return example(schema.anyOf[0]);
  switch (Array.isArray(schema.type) ? schema.type[0] : schema.type) {
    case "object": return Object.fromEntries((schema.required ?? []).map((name) => [name, example(schema.properties?.[name] ?? {})]));
    case "array": return [];
    case "number": case "integer": return schema.minimum ?? 0;
    case "boolean": return false;
    case "null": return null;
    default: return "";
  }
}

export function ToolRunner({ tools, result, onCall }: { tools: Tool[]; result: ToolResult | null; onCall: (name: string, args: Record<string, unknown>) => void }) {
  const [chosen, setChosen] = useState(tools[0].name);
  const tool = tools.find(({ name }) => name === chosen) ?? tools[0];
  const schema = tool.inputSchema as Schema;
  const names = Object.keys(schema.properties ?? {});
  const [written, setWritten] = useState<Record<string, string>>({});
  const text = written[tool.name] ?? JSON.stringify(example({ ...schema, type: "object" }), null, 2);
  const [error, setError] = useState("");

  return (
    <div className="tool-runner">
      <div className="tool-list" role="group" aria-label="Tools">
        {tools.map(({ name }) => (
          <button key={name} type="button" className="button tool-chip" aria-pressed={name === tool.name} onClick={() => { setChosen(name); setError(""); }}>{name}</button>
        ))}
      </div>
      <form onSubmit={(event) => {
        event.preventDefault();
        try {
          const args: unknown = names.length ? JSON.parse(text || "{}") : {};
          if (typeof args !== "object" || !args || Array.isArray(args)) throw new Error("The arguments must be a JSON object.");
          setError("");
          onCall(tool.name, args as Record<string, unknown>);
        } catch (problem) {
          setError(problem instanceof SyntaxError ? "These arguments are not valid JSON." : String((problem as Error).message));
        }
      }}>
        {tool.description && <p className="inspector-note">{tool.description}</p>}
        {names.length > 0 && (
          <label className="settings-field">
            <span className="field-heading">Arguments
              <span className="muted">{names.map((name) => schema.required?.includes(name) ? name : `${name}?`).join(", ")}</span>
            </span>
            <textarea rows={Math.min(10, Math.max(3, text.split("\n").length))} spellCheck={false} value={text}
              onChange={(event) => setWritten({ ...written, [tool.name]: event.target.value })} />
          </label>
        )}
        <div className="button-row">
          <button type="submit" className="button consent-agree" disabled={result?.status === "running"}><Play size={13} aria-hidden="true" /> Call {tool.name}</button>
          {error && <span className="inline-error" role="alert">{error}</span>}
        </div>
      </form>
      {result && (
        <div className="tool-result" aria-live="polite">
          <code>{result.name}</code>
          {result.status === "running" && <p className="inspector-note">Running…</p>}
          {result.status === "error" && <p className="inline-error">{result.message}</p>}
          {result.status === "done" && <pre>{JSON.stringify(result.value, null, 2)}</pre>}
        </div>
      )}
    </div>
  );
}
