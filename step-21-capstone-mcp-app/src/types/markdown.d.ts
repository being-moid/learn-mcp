// Markdown files bundled as text (wrangler.jsonc "rules"): the skills (step 10).
declare module "*.md" {
  const text: string;
  export default text;
}
