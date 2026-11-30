import privacyPolicy from "../../../PRIVACY.md";
import termsOfService from "../../../TERMS.md";

// The privacy policy and terms of service, as pages (step 21): clients ask
// for them before connecting, and a directory listing would need them.

export function handleLegalRoute(request: Request, pathname: string): Response | undefined {
  if (request.method !== "GET" || (pathname !== "/privacy" && pathname !== "/terms")) return undefined;
  return pathname === "/privacy" ? page("Privacy policy", markdownToHtml(privacyPolicy)) : page("Terms of service", markdownToHtml(termsOfService));
}

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Just enough Markdown for the two policies: headings, lists, bold and paragraphs. */
function markdownToHtml(markdown: string): string {
  const inline = (s: string) => escape(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  const html: string[] = [];
  let list = false;
  for (const line of markdown.split("\n")) {
    const item = /^- (.*)/.exec(line);
    if (!item && list) {
      html.push("</ul>");
      list = false;
    }
    if (item) {
      if (!list) html.push("<ul>");
      list = true;
      html.push(`<li>${inline(item[1]!)}</li>`);
    } else if (/^# /.test(line)) continue; // the page has its own title
    else if (/^## /.test(line)) html.push(`<h2>${inline(line.slice(3))}</h2>`);
    else if (line.trim()) html.push(`<p>${inline(line)}</p>`);
  }
  if (list) html.push("</ul>");
  return html.join("\n");
}

function page(title: string, body: string, status = 200): Response {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · Stockroom Inventory</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;color:CanvasText;background:Canvas}h1{font-size:24px}h2{font-size:18px;margin-top:24px}</style>
</head><body><h1>${escape(title)}</h1>${body}</body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
