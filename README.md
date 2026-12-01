# Relay

Shopify-focused omnichannel customer messaging workspace.

## Build plan

### Phase 1 — Inbox product foundation

Current prototype: a responsive shared inbox with channel labels, conversation search and filters, message thread, reply composer, customer profile, linked order cards, and Shopify action entry points. The sample data is local and illustrative. This phase defines the primary operator workflow and the channel-neutral conversation model.

### Phase 2 — Shared inbox foundation (in progress)

Added Firebase email/password agent sign-in with an email allowlist, a Shopify-domain allowlist, authenticated inbox APIs, Firestore-backed conversation/message loading, signed inbound webhook normalization for WhatsApp, Messenger, Instagram DMs, Facebook Page comments, and Instagram comments. Agents can reply to DMs during the customer-service window and post public replies to supported comments. The UI uses sample conversations when workspace sign-in is not configured.

Shopify customers and the latest 500 orders per store can be synced by workspace admins using the authenticated sync endpoint. The WhatsApp templates page provides editable starter examples for order confirmation, abandoned checkout, COD verification, fulfillment, and post-delivery feedback. Workspace admins can submit templates to Meta for review; Meta decides approval. These recipes are drafts and do not trigger messages yet. Still required: incremental Shopify sync, order actions, email/storefront channels, delivery receipts, campaign revenue attribution, consent-aware broadcasts, automation execution, privacy redaction handling, and Shopify Flow. Live support reports include conversation volume, open/resolved/unread totals, channel mix, and average first-response time. Meta webhook subscriptions and app review must be configured before real events arrive.

## Run the prototype

For local development, install Node 20+ and dependencies with `npm install`, copy `.env.example` to `.env`, provide Firebase Admin credentials and `TOKEN_ENCRYPTION_KEY`, then run `npm start`. Open `http://localhost:3000`.

## Channel setup

Open Channel setup from the inbox to manage Shopify, Meta, and email provider settings inside Newton Chat. Shopify app credentials, Meta app credentials, the Meta webhook verify token, and Resend email settings are encrypted in Firestore. On a new workspace, the sign-in page offers a one-time first-admin form for `sherif@zahrangroup.com`; it asks for the store domain and password, creates the Firebase Auth user, and sends an email verification link. After verification, signing in claims the admin role and store access in Firestore. This bootstrap is disabled once an admin exists. Add the displayed OAuth callback URL to Shopify or Meta when those providers request it.

The existing `newton-chat-320d2` Firebase project is registered in `firebase-config.json` and its web app configuration is used by Newton Chat's Firebase email/password Authentication calls. Email/Password sign-in is enabled in Firebase Authentication. The existing default Firestore database is in `nam5`; the app accesses it through Firebase Admin, and `firestore.rules` keeps direct browser reads and writes denied. You do not need to create another Firebase web app or provide the public Web API key as a deployment variable.

The private Firebase Admin credential and `TOKEN_ENCRYPTION_KEY` are server root secrets, so they cannot safely be collected and stored by the app they are meant to authorize. For a Google Cloud runtime, the server uses Application Default Credentials. On Vercel, Firebase Admin still needs a service-account credential and encryption key in Vercel's server-side secret store; alternatively, move the server to a Google Cloud runtime with an attached service identity. Never put a service-account key in browser code, Firestore, or chat. New-workspace agent, admin, and store allowlists are no longer required; the first admin and store are saved in Firestore from the app once server access is available.

Meta authorization discovers Pages, linked professional Instagram accounts, and WhatsApp business phone numbers. Subscribe to the Page `feed` field, Instagram `comments` field, and WhatsApp `messages` field in Meta Developer settings before expecting live events. Comment ingestion/replies require the relevant Meta permissions and app review; configure Page and Instagram webhook subscriptions for every connected account. Meta App Review and business verification may be required. When agent sign-in is configured, the inbox reads and writes Firestore data; otherwise it stays in sample mode.

## Deploy to Vercel

The app is configured as a Node serverless function with static frontend assets. Deploy it to your chosen host. The Firebase project ID and public web config are included in `firebase-config.json`; configure Firebase Admin credentials and the encryption bootstrap key in the server runtime's secret store (or use Application Default Credentials on Google Cloud). Shopify, Meta, email, and webhook settings are then managed inside Newton Chat. Register `/auth/callback`, `/auth/meta/callback`, and `/webhooks/meta` with the matching external provider. Do not commit `.env` or credentials.

For Vertex AI, enable Vertex AI in a Google Cloud project, provide Application Default Credentials to the server runtime (for example, a service account on the hosting platform), and set `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`, and optionally `VERTEX_MODEL`. Do not put service account credentials in browser code or commit them.

## Next app milestones

1. Add comment ingestion and supported public/private reply actions.
2. Sync Shopify customers and orders into the customer sidebar.
3. Implement permission-checked order edits, refunds, and cancellations.
4. Add WhatsApp template management, opt-in capture, campaigns, and recovery automations.
5. Add email and storefront chat adapters, then live service analytics.

### Workspace database and menu links

Firestore initializes its schema marker at version 2. Campaign and automation drafts are stored per Shopify store in `shops/{shop}/workspace_data/shared`; notification and personal workspace preferences are stored per Firebase user in `shops/{shop}/workspace_data/{uid}`. The authenticated `/api/workspace/data` route reads and writes only these supported keys. Main menu pages are addressable with URL hashes such as `/#reports`, and browser back/forward restores the selected page. Channel setup includes per-connection guides and an admin-only Shopify customer/order sync action.
