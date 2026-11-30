# Privacy policy

**Draft for the bootcamp's fictional client, Stockroom. Have a lawyer review it before real customers use the service.** Last updated: 1 December 2026.

Stockroom ("we") runs the Stockroom sales assistant: an MCP server that AI apps such as Claude and ChatGPT connect to, for small distributors and retailers ("your company").

## What we collect

- **Account details:** your name, email address and password (stored hashed), and the companies you belong to, with your role in each.
- **Your company's business records:** orders, customers, products, imports, reports, settings, policies and the company playbook, which you or your colleagues enter through the assistant.
- **Usage:** which tools were called, by which account, for which company, when, how long they took and whether they worked. We never record the tools' arguments or results in these logs.
- **Billing:** your company's plan, and the Stripe customer and subscription IDs. Card details go to Stripe only. We never see or store them.

## What we don't collect

We don't receive your conversations with the AI app, only the tool calls it makes to our server. We don't sell data, show ads, or use your company's records to train AI models.

## How we use it

We use it to provide the service to your company, keep each company's data apart, enforce your plan's limits, bill through Stripe, send the emails the service needs (sign-up confirmation, invitations), and investigate problems and abuse.

## Who processes it

- **Cloudflare** (hosting, logs, sign-in data)
- **Neon** (business database)
- **Resend** (email)
- **Stripe** (payments)
- **Cloudflare Workers AI** (search embeddings of your policies and products, processed without being stored by the model provider)

The AI app you connect (Claude, ChatGPT) receives the tool results you ask for, under its own privacy policy.

## Keeping companies apart

Every record carries your company's ID. The database refuses rows from any other company (row-level security), whoever asks. Background jobs re-check your membership before acting.

## How long we keep it

We keep your company's records while it has an account, and delete them within 30 days of a closure request. Logs are kept for 7 days and billing records for as long as tax law requires.

## Your rights

You can ask to see, correct, export or delete your data by emailing privacy@stockroom.example. An Owner can ask for the whole company's data to be exported or deleted.

## Changes

We'll post changes here, and email Owners about significant ones before they take effect.
