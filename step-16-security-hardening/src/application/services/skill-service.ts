import { can, type Membership } from "../../domain/entities/membership";
import { ForbiddenError, GuardrailError } from "../../domain/errors";
import type { MembershipReader } from "../../domain/ports/persistence/membership-reader";
import type { PlaybookRepository } from "../../domain/ports/persistence/playbook-repository";
import {
  asQuotedData,
  COMPANY_PLAYBOOK_URI,
  digest,
  EMPTY_PLAYBOOK,
  PLAYBOOK_LIMIT,
  renderPlaybookSkill,
  type Playbook,
  type SkillDefinition,
  type SkillFile,
} from "../../domain/skills";

// The skills this server offers the caller (Skills over MCP, step 10):
//   monthly-sales-review  shared: the same files for every company, no data
//   company-playbook      built for the caller's company from its playbook
//                         settings, so each company sees only its own
// The company comes from the caller's membership (the token), never from a
// skill URI or any other input: the playbook URI is the same for everyone and
// always means "the caller's company's playbook".

export interface SkillEntry {
  uri: string;
  frontmatter: SkillDefinition["frontmatter"];
  resources: Array<{ uri: string; digest: string; size: number }>;
}

export interface SkillServiceDependencies {
  playbooks: PlaybookRepository;
  memberships: MembershipReader;
  /** The shared skills, from the skills/ folder (bundled as text). */
  shared: SkillDefinition[];
}

export class SkillService {
  constructor(
    private readonly deps: SkillServiceDependencies,
    private readonly caller: Membership,
  ) {}

  /** Every skill this caller may see: the shared ones, and their company's playbook if they can read sales. */
  async definitions(): Promise<SkillDefinition[]> {
    const skills = [...this.deps.shared];
    if (can(this.caller, "sales:read")) skills.push(await this.companyPlaybook());
    return skills;
  }

  async list(): Promise<SkillEntry[]> {
    return Promise.all((await this.definitions()).map(entry));
  }

  /** The entry for one skill, or null if this caller isn't served a skill at that URI. */
  async get(uri: string): Promise<SkillEntry | null> {
    const skill = (await this.definitions()).find((s) => s.uri === uri);
    return skill ? entry(skill) : null;
  }

  /** One file of a skill this caller is served, or null. */
  async file(uri: string): Promise<{ file: SkillFile; perCompany: boolean } | null> {
    for (const skill of await this.definitions()) {
      const file = skill.files.find((f) => f.uri === uri);
      if (file) return { file, perCompany: skill.perCompany };
    }
    return null;
  }

  /** Saves the playbook settings (admins: playbook:manage). The skill's version moves with them. */
  async updatePlaybook(change: Partial<Pick<Playbook, "salesTargets" | "productTerms" | "signOffSteps">>): Promise<Playbook> {
    if (!can(this.caller, "playbook:manage")) throw new ForbiddenError("playbook:manage");
    if (change.salesTargets === undefined && change.productTerms === undefined && change.signOffSteps === undefined) {
      throw new GuardrailError("Say what to change: sales_targets, product_terms or sign_off_steps.");
    }
    const current = (await this.deps.playbooks.get()) ?? EMPTY_PLAYBOOK;
    const next = {
      salesTargets: change.salesTargets !== undefined ? asQuotedData(change.salesTargets) : current.salesTargets,
      productTerms: change.productTerms !== undefined ? asQuotedData(change.productTerms) : current.productTerms,
      signOffSteps: change.signOffSteps !== undefined ? asQuotedData(change.signOffSteps) : current.signOffSteps,
    };
    for (const [field, text] of Object.entries(next)) {
      if (text.length > PLAYBOOK_LIMIT) throw new GuardrailError(`${field} is longer than ${PLAYBOOK_LIMIT} characters.`);
    }
    return this.deps.playbooks.save(next, this.caller.userId);
  }

  private async companyPlaybook(): Promise<SkillDefinition> {
    const playbook = (await this.deps.playbooks.get()) ?? EMPTY_PLAYBOOK;
    const name = (await this.deps.memberships.organizationName(this.caller.organizationId)) ?? "your company";
    const text = renderPlaybookSkill(name, playbook);
    return {
      uri: COMPANY_PLAYBOOK_URI,
      frontmatter: parseFrontmatter(text),
      files: [{ uri: COMPANY_PLAYBOOK_URI, text, mimeType: "text/markdown" }],
      perCompany: true,
    };
  }
}

async function entry(skill: SkillDefinition): Promise<SkillEntry> {
  return {
    uri: skill.uri,
    frontmatter: skill.frontmatter,
    resources: await Promise.all(skill.files.map(async (f) => ({ uri: f.uri, ...(await digest(f.text)) }))),
  };
}

/**
 * The frontmatter of a SKILL.md as a JSON object, verbatim (the spec requires
 * the entry's frontmatter to match the file). Handles the YAML these skills
 * use: `key: value` pairs and one level of nested map, values optionally quoted.
 */
export function parseFrontmatter(text: string): SkillDefinition["frontmatter"] {
  const match = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!match) throw new Error("SKILL.md must start with --- frontmatter ---");
  const out: Record<string, unknown> = {};
  let nested: Record<string, string> | null = null;
  for (const line of match[1].split("\n")) {
    const kv = line.match(/^(\s*)([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const [, indent, key, raw] = kv;
    const value = raw.replace(/^"(.*)"$/, "$1");
    if (indent) {
      if (nested) nested[key] = value;
    } else if (raw === "") {
      nested = {};
      out[key] = nested;
    } else {
      nested = null;
      out[key] = value;
    }
  }
  if (typeof out.name !== "string" || typeof out.description !== "string") throw new Error("SKILL.md frontmatter needs name and description");
  return out as SkillDefinition["frontmatter"];
}
