import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { App } from "@modelcontextprotocol/ext-apps";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";

// What every widget shares: connecting to the host through the standard
// MCP Apps API (@modelcontextprotocol/ext-apps, nothing Claude- or
// ChatGPT-specific), following the host's theme and fonts, and receiving the
// tool's input and result. The widget only ever shows what the tool returned
// for the signed-in user's company; anything it asks for later goes through
// app.callServerTool, which the server checks like any other call.

export interface ToolState<T> {
  app: App | null;
  /** The tool's structuredContent, once the result arrives. */
  data: T | null;
  /** The arguments the model called the tool with. */
  input: Record<string, unknown> | null;
  error: string | null;
}

export function useTool<T>(name: string): ToolState<T> {
  const [data, setData] = useState<T | null>(null);
  const [input, setInput] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { app, error: connectError } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    autoResize: true,
    // Handlers go on before connecting, so the first result isn't missed.
    onAppCreated: (created) => {
      created.ontoolinput = (params) => setInput((params.arguments ?? {}) as Record<string, unknown>);
      created.ontoolresult = (result) => {
        if (result.isError) setError(textOf(result.content) || "The tool failed.");
        else setData((result.structuredContent ?? null) as T | null);
      };
    },
  });
  useHostStyles(app, app?.getHostContext());
  useEffect(() => {
    if (connectError) setError(`Couldn't connect to the chat: ${connectError.message}`);
  }, [connectError]);
  return { app, data, input, error };
}

/** The text parts of a tool result, joined: what an error says. */
export function textOf(content: unknown): string {
  return Array.isArray(content) ? content.filter((c) => c?.type === "text").map((c) => c.text).join("\n") : "";
}

export const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function Status({ error, waiting }: { error: string | null; waiting: string }) {
  if (error) return <p role="alert" className="error">{error}</p>;
  return <p className="muted" aria-live="polite">{waiting}</p>;
}

export function mount(element: React.ReactElement): void {
  createRoot(document.getElementById("root")!).render(element);
}
