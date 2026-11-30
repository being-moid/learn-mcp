import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Services } from "../../../composition";
import { can } from "../../../domain/entities/membership";
import { COMPANY_PLAYBOOK_URI, SKILLS_EXTENSION } from "../../../domain/skills";
import { SHARED_SKILLS } from "./catalog";

// Skills over MCP (io.modelcontextprotocol/skills, beta) on this server:
//   - the extension is declared in the server's capabilities;
//   - skills/list and skills/get return each skill's entry (frontmatter and
//     every file with its SHA-256 digest and size);
//   - each file is an ordinary resource at its skill:// URI, read with
//     resources/read.
// Results that depend on the caller (any listing that includes the company
// playbook, and the playbook itself) say cacheScope "private" with no
// lifetime, so no shared cache can hand one company's playbook to another.
// The shared skill's files are the same for everyone and may be cached publicly.

const ListParams = z.looseObject({ cursor: z.string().optional() });
const GetParams = z.looseObject({ uri: z.string().min(1).max(500) });
const PRIVATE = { ttlMs: 0, cacheScope: "private" } as const;

export function registerSkills(server: McpServer, services: Services): void {
  server.server.registerCapabilities({ extensions: { [SKILLS_EXTENSION]: {} } });

  server.server.setRequestHandler("skills/list", { params: ListParams }, async () => ({
    resultType: "complete",
    skills: await services.skills.list(),
    ...PRIVATE,
  }));

  server.server.setRequestHandler("skills/get", { params: GetParams }, async ({ uri }) => {
    const skill = await services.skills.get(uri);
    if (!skill) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `No skill is served at ${uri}`);
    return { resultType: "complete", skill, ...(uri === COMPANY_PLAYBOOK_URI ? PRIVATE : { ttlMs: 3_600_000, cacheScope: "public" }) };
  });

  // The files, as resources. Which ones exist doesn't depend on the company
  // (every company has a playbook at the same URI); what the playbook says does.
  const files = SHARED_SKILLS.flatMap((s) => s.files.map((f) => ({ ...f, perCompany: false })));
  if (can(services.caller, "sales:read")) files.push({ uri: COMPANY_PLAYBOOK_URI, text: "", mimeType: "text/markdown", perCompany: true });
  for (const file of files) {
    const name = file.uri.replace("skill://stockroom/", "");
    server.registerResource(
      name,
      file.uri,
      {
        mimeType: file.mimeType,
        description: file.perCompany ? "Your company's playbook skill (its targets, terms and sign-off steps)." : "Part of the shared monthly-sales-review skill.",
        cacheHint: file.perCompany ? PRIVATE : { ttlMs: 3_600_000, cacheScope: "public" },
      },
      async (uri) => {
        const found = await services.skills.file(uri.href);
        if (!found) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `No skill file is served at ${uri.href}`);
        return { contents: [{ uri: uri.href, mimeType: found.file.mimeType, text: found.file.text }] };
      },
    );
  }
}
