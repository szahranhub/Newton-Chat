# Relay

Shopify-focused omnichannel customer messaging workspace.

## Build plan

### Phase 1 — Inbox product foundation

Current prototype: a responsive shared inbox with channel labels, conversation search and filters, message thread, reply composer, customer profile, linked order cards, and Shopify action entry points. The sample data is local and illustrative. This phase defines the primary operator workflow and the channel-neutral conversation model.

### Phase 2 — Shared inbox foundation (in progress)

Added Firebase email/password agent sign-in with an email allowlist, a Shopify-domain allowlist, authenticated inbox APIs, Firestore-backed conversation/message loading, signed inbound webhook normalization for WhatsApp, Messenger, Instagram DMs, Facebook Page comments, and Instagram comments. Agents can reply to DMs during the customer-service window and post public replies to supported comments. The UI uses sample conversations when workspace sign-in is not configured.

Shopify customers and the latest 500 orders per store can be synced by workspace admins using the authenticated sync endpoint. The WhatsApp templates page provides editable starter examples for order confirmation, abandoned checkout, COD verification, fulfillment, and post-delivery feedback. Workspace admins can submit templates to Meta for review; Meta decides approval. These recipes are drafts and do not trigger messages yet. Still required: incremental Shopify sync, order actions, email/storefront channels, delivery receipts, campaign revenue attribution, consent-aware broadcasts, automation execution, privacy redaction handling, and Shopify Flow. Live support reports include conversation volume, open/resolved/unread totals, channel mix, and average first-response time. Meta webhook subscriptions and app review must be configured before real events arrive.

## Run the prototype

For local development, install Node 20+ and dependencies with `npm install`, copy `.env.example` to `.env`, fill the required values, then run `npm start`. Open `http://localhost:3000`.

## Channel setup

Open `/setup.html` from the settings button in the inbox to see database and channel readiness. Firestore must be configured with `FIREBASE_PROJECT_ID` and server-only `FIREBASE_SERVICE_ACCOUNT_JSON`. For agent access, set `FIREBASE_WEB_API_KEY`, create accounts in Firebase Authentication, list agent emails in `RELAY_AGENT_EMAILS`, and admin emails in `RELAY_ADMIN_EMAILS`, and list installed domains (without protocol) in `RELAY_ALLOWED_SHOPS`. Add `https://<your-domain>/auth/callback` to Shopify's allowed redirect URLs and configure `SETUP_ADMIN_TOKEN` before saving Meta credentials.

Meta authorization discovers Pages, linked professional Instagram accounts, and WhatsApp business phone numbers. Subscribe to the Page `feed` field, Instagram `comments` field, and WhatsApp `messages` field in Meta Developer settings before expecting live events. Comment ingestion/replies require the relevant Meta permissions and app review; configure Page and Instagram webhook subscriptions for every connected account. Meta App Review and business verification may be required. When agent sign-in is configured, the inbox reads and writes Firestore data; otherwise it stays in sample mode.

## Deploy to Vercel

The app is configured as a Vercel Node serverless function with static frontend assets. Import this repository into Vercel, set the environment variables from `.env.example` in Project Settings, and deploy. Set `APP_URL` to the production domain and register `/auth/callback`, `/auth/meta/callback`, and `/webhooks/meta` with their providers. Do not commit `.env` or credentials.

For Vertex AI, enable Vertex AI in a Google Cloud project, provide Application Default Credentials to the server runtime (for example, a service account on the hosting platform), and set `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`, and optionally `VERTEX_MODEL`. Do not put service account credentials in browser code or commit them.

## Next app milestones

1. Add comment ingestion and supported public/private reply actions.
2. Sync Shopify customers and orders into the customer sidebar.
3. Implement permission-checked order edits, refunds, and cancellations.
4. Add WhatsApp template management, opt-in capture, campaigns, and recovery automations.
5. Add email and storefront chat adapters, then live service analytics.

### Workspace database and menu links

Firestore initializes its schema marker at version 2. Campaign and automation drafts are stored per Shopify store in `shops/{shop}/workspace_data/shared`; notification and personal workspace preferences are stored per Firebase user in `shops/{shop}/workspace_data/{uid}`. The authenticated `/api/workspace/data` route reads and writes only these supported keys. Main menu pages are addressable with URL hashes such as `/#reports`, and browser back/forward restores the selected page. Channel setup includes per-connection guides and an admin-only Shopify customer/order sync action.
