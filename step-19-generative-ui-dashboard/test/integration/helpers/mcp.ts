import { exports } from "cloudflare:workers";
import { MCP_URL, sharedAccount } from "./oauth";

const PROTOCOL_VERSION = "2026-07-28";
let nextId = 1;

const META = {
  "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "notes-test", version: "0.0.0" },
};

// Builds one stateless MCP request, as a 2026-07-28 client does: no
// initialize handshake and no session header. The protocol version and the
// client's capabilities travel with every request, in headers and _meta.
// `name` fills the Mcp-Name header, which mirrors params.name (tools, prompts)
// or params.uri (resources). Every request carries a real access token: by
// default the shared test account's (see oauth.ts), or `token` if given.
export async function mcpRequest(
  method: string,
  params: Record<string, unknown>,
  name?: string,
  token?: string,
): Promise<{ id: number; request: Request }> {
  const id = nextId++;
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": PROTOCOL_VERSION,
    "mcp-method": method,
    host: new URL(MCP_URL).host,
    authorization: `Bearer ${token ?? (await sharedAccount()).token}`,
  };
  if (name) headers["mcp-name"] = name;
  // A test may add to the _meta (e.g. declare the Tasks extension in clientCapabilities).
  const body = JSON.stringify({ jsonrpc: "2.0", id, method, params: { ...params, _meta: { ...META, ...((params._meta as object | undefined) ?? {}) } } });
  return { id, request: new Request(MCP_URL, { method: "POST", headers, body }) };
}

/** Sends one request and returns its JSON-RPC message (result or error). */
export async function rpc(method: string, params: Record<string, unknown> = {}, name?: string, token?: string): Promise<any> {
  const { id, request } = await mcpRequest(method, params, name, token);
  const res = await exports.default.fetch(request);
  if (res.status !== 200) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  const msg = await readMessage(res);
  if (msg.id !== id) throw new Error(`Response id ${msg.id} does not match request id ${id}`);
  return msg;
}

/** Calls a tool and returns its result, throwing on a JSON-RPC error. */
export async function callTool(name: string, args: Record<string, unknown>, token?: string): Promise<any> {
  const msg = await rpc("tools/call", { name, arguments: args }, name, token);
  if (msg.error) throw new Error(`JSON-RPC error: ${JSON.stringify(msg.error)}`);
  return msg.result;
}

// The server may answer with plain JSON or with a short SSE stream.
async function readMessage(res: Response): Promise<any> {
  const text = await res.text();
  if (!res.headers.get("content-type")?.includes("text/event-stream")) return JSON.parse(text);
  return text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => JSON.parse(line.slice(5)))
    .find((msg) => "result" in msg || "error" in msg);
}

/**
 * Calls a destructive tool the way a client without elicitation does (step
 * 16's two-call fallback): the first call returns a confirmation token, and
 * the second sends it back. Returns the final result, or the first if it
 * didn't ask (an error, or a refusal before asking).
 */
export async function callConfirmed(name: string, args: Record<string, unknown>, token?: string): Promise<any> {
  const first = await callTool(name, args, token);
  if (!first.structuredContent?.confirmationRequired) return first;
  return callTool(name, { ...args, confirmation: first.structuredContent.confirmation }, token);
}
