import monthlySalesReview from "../../../../skills/monthly-sales-review/SKILL.md";
import monthlySalesReviewChecklist from "../../../../skills/monthly-sales-review/references/checklist.md";
import { parseFrontmatter } from "../../../application/services/skill-service";
import type { SkillDefinition } from "../../../domain/skills";

// The shared skills, from the versioned skills/ folder next to the code
// (bundled into the Worker as text by the "rules" in wrangler.jsonc). They
// hold no company's data and only use tools that act for the caller's company.
const base = "skill://stockroom/monthly-sales-review";

export const SHARED_SKILLS: SkillDefinition[] = [
  {
    uri: `${base}/SKILL.md`,
    frontmatter: parseFrontmatter(monthlySalesReview),
    files: [
      { uri: `${base}/SKILL.md`, text: monthlySalesReview, mimeType: "text/markdown" },
      { uri: `${base}/references/checklist.md`, text: monthlySalesReviewChecklist, mimeType: "text/markdown" },
    ],
    perCompany: false,
  },
];
