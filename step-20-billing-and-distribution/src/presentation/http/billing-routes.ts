import privacyPolicy from "../../../PRIVACY.md";
import termsOfService from "../../../TERMS.md";

// The billing and legal pages (step 20). They run outside the chat, in the
// browser:
//   POST /stripe/webhook     Stripe's events (signature checked first)
//   GET  /billing/checkout   an upgrade link: a sealed token -> Stripe Checkout
//   GET  /billing/done       where Stripe sends the user after paying
//   GET  /billing/cancelled  where Stripe sends the user if they go back
//   GET  /privacy, /terms    the policies the directories ask for
// The routes take their logic as functions, so this file only does HTTP.

export interface BillingRouteHandlers {
  webhook(rawBody: string, signature: string | null): Promise<{ status: number; body: string }>;
  openUpgradeLink(token: string, requestId: string): Promise<{ ok: true; url: string } | { ok: false; status: number; message: string }>;
}

export const BILLING_PATHS = new Set(["/stripe/webhook", "/billing/checkout", "/billing/done", "/billing/cancelled", "/privacy", "/terms"]);

export async function handleBillingRoute(request: Request, pathname: string, handlers: () => BillingRouteHandlers): Promise<Response | undefined> {
  if (!BILLING_PATHS.has(pathname)) return undefined;
  const url = new URL(request.url);

  if (pathname === "/stripe/webhook") {
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    // Read the raw text: the signature is over the exact bytes Stripe sent.
    const result = await handlers().webhook(await request.text(), request.headers.get("stripe-signature"));
    return new Response(result.body, { status: result.status, headers: { "content-type": "text/plain" } });
  }
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });

  if (pathname === "/billing/checkout") {
    const token = url.searchParams.get("t");
    if (!token) return page("Upgrade link missing", "<p>Open the upgrade link from get_my_plan (or the message about your plan's limit) again.</p>", 400);
    const opened = await handlers().openUpgradeLink(token, request.headers.get("cf-ray") ?? crypto.randomUUID());
    if (!opened.ok) return page("Can't open the checkout", `<p>${escape(opened.message)}</p><p>Ask for a new upgrade link in the chat (get_my_plan).</p>`, opened.status);
    // To Stripe's own page: payment never touches this server or the chat.
    return new Response(null, { status: 303, headers: { location: opened.url, "cache-control": "no-store" } });
  }
  if (pathname === "/billing/done") {
    return page(
      "Thank you",
      "<p>Stripe has your payment. Your company's plan changes as soon as Stripe confirms it, usually within seconds.</p><p>Go back to the chat and ask “what's my plan?” to see it.</p>",
    );
  }
  if (pathname === "/billing/cancelled") return page("No change", "<p>You left the checkout before paying, so nothing changed. You can upgrade any time from the chat.</p>");
  if (pathname === "/privacy") return page("Privacy policy", markdownToHtml(privacyPolicy));
  return page("Terms of service", markdownToHtml(termsOfService));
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
<title>${escape(title)} · Stockroom</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 16px;color:CanvasText;background:Canvas}h1{font-size:24px}h2{font-size:18px;margin-top:24px}</style>
</head><body><h1>${escape(title)}</h1>${body}</body></html>`;
  return new Response(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
