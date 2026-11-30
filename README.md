# Relay

Shopify-focused omnichannel customer messaging workspace.

## Build plan

### Phase 1 — Inbox product foundation

Current prototype: a responsive shared inbox with channel labels, conversation search and filters, message thread, reply composer, customer profile, linked order cards, and Shopify action entry points. The sample data is local and illustrative. This phase defines the primary operator workflow and the channel-neutral conversation model.

### Phase 2 — Integrations foundation (in progress)

Added a Node backend, PostgreSQL schema, Shopify OAuth install flow with expiring state, encrypted offline tokens, signed Shopify/Meta webhook verification, webhook deduplication, outbound Meta/WhatsApp adapter entry points, and a Vertex AI reply-draft endpoint. The composer can request a Vertex AI draft; it must be reviewed before sending.

Still required for production: normalize and persist inbound channel events, finish privacy redaction handlers and session/auth protection for app APIs, implement email/storefront adapters, order synchronization and safe order mutations, opt-in UX, campaigns, retries, and Shopify Flow. The current provider handlers acknowledge Meta events but do not yet create inbox records. Shopify order actions remain UI placeholders.

## Run the prototype

For local development, install Node 20+, PostgreSQL, and dependencies with `npm install`; create a database, copy `.env.example` to `.env`, fill the required values, apply `schema.sql` with `npm run db:migrate`, then run `npm start`. Open `http://localhost:3000`.

## Channel setup

Open `/setup.html` from the settings button in the inbox to see database and channel readiness. The page never accepts or displays API secrets; configure those in the deployment environment. Shopify OAuth can start from this page after the Shopify app keys, `APP_URL`, database, schema, and 32-byte encryption key are ready. Add `https://<your-domain>/auth/callback` to the Shopify app's allowed redirect URLs.

WhatsApp currently has outbound API scaffolding and Meta webhook signature verification, but incoming events are not yet stored as inbox conversations. Instagram/Messenger OAuth and account selection, email, and storefront chat are not implemented. Treat the inbox data as sample data until those paths and persistent inbox loading are completed.

## Deploy to Vercel

The app is configured as a Vercel Node serverless function with static frontend assets. Import this repository into Vercel, set the environment variables from `.env.example` in Project Settings, and deploy. Use a hosted PostgreSQL database and run `npm run db:migrate` once with the production `DATABASE_URL` before accepting traffic. Set `APP_URL` to the production domain and register `/auth/callback` and `/webhooks/meta` with their providers. Do not commit `.env` or credentials.

For Vertex AI, enable Vertex AI in a Google Cloud project, provide Application Default Credentials to the server runtime (for example, a service account on the hosting platform), and set `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`, and optionally `VERTEX_MODEL`. Do not put service account credentials in browser code or commit them.

To attach this project to GitHub, provide or create a repository for this app and add its remote. The connected GitHub account currently exposes unrelated repositories; none has been selected for this project.
