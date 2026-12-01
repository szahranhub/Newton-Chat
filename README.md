# Relay

Shopify-focused omnichannel customer messaging workspace.

## Build plan

### Phase 1 — Inbox product foundation

Current prototype: a responsive shared inbox with channel labels, conversation search and filters, message thread, reply composer, customer profile, linked order cards, and Shopify action entry points. The sample data is local and illustrative. This phase defines the primary operator workflow and the channel-neutral conversation model.

### Phase 2 — Integrations foundation (in progress)

Added a Node backend, Firebase Firestore persistence, Shopify OAuth install flow with expiring state, encrypted channel tokens, signed Shopify/Meta webhook verification, webhook deduplication, Meta authorization for Page and linked Instagram discovery (plus WhatsApp business phone discovery when Meta grants access), and a Vertex AI reply-draft endpoint. The composer can request a Vertex AI draft; it must be reviewed before sending. Message sending remains disabled until workspace authentication and access checks are implemented.

Still required for production: normalize and persist inbound channel events, finish privacy redaction handlers and session/auth protection for app APIs, implement email/storefront adapters, order synchronization and safe order mutations, opt-in UX, campaigns, retries, and Shopify Flow. The current provider handlers acknowledge Meta events but do not yet create inbox records. Shopify order actions remain UI placeholders.

## Run the prototype

For local development, install Node 20+ and dependencies with `npm install`, copy `.env.example` to `.env`, fill the required values, then run `npm start`. Open `http://localhost:3000`.

## Channel setup

Open `/setup.html` from the settings button in the inbox to see database and channel readiness. The page never displays saved secrets. It can accept Meta App credentials and sends them over HTTPS for encrypted server-side storage. Firestore must exist before connection, with `FIREBASE_PROJECT_ID` and a server-only `FIREBASE_SERVICE_ACCOUNT_JSON` service credential set in Vercel. Firestore is schema-less; the server automatically creates/updates a small schema-version marker at startup, and collections are created on first write. Shopify OAuth can start after its app keys, `APP_URL`, Firebase, and 32-byte encryption key are ready. Add `https://<your-domain>/auth/callback` to the Shopify app's allowed redirect URLs. Meta OAuth uses `https://<your-domain>/auth/meta/callback`. Configure `SETUP_ADMIN_TOKEN` in Vercel, then save `META_APP_ID` and `META_APP_SECRET` from the setup page; the secret is encrypted in Firestore. Firebase service account JSON and the encryption key remain server-only Vercel variables because they bootstrap database access and secret storage.

Meta authorization discovers Pages, linked professional Instagram accounts, and WhatsApp business phone numbers the authorizing account can access. Meta App Review / business verification may be required for external businesses, and WhatsApp Embedded Signup may be needed for a new business onboarding flow. Inbound Meta events are not yet stored as inbox conversations. Treat the inbox data as sample data until inbound sync and persistent inbox loading are completed.

## Deploy to Vercel

The app is configured as a Vercel Node serverless function with static frontend assets. Import this repository into Vercel, set the environment variables from `.env.example` in Project Settings, and deploy. Set `APP_URL` to the production domain and register `/auth/callback`, `/auth/meta/callback`, and `/webhooks/meta` with their providers. Do not commit `.env` or credentials.

For Vertex AI, enable Vertex AI in a Google Cloud project, provide Application Default Credentials to the server runtime (for example, a service account on the hosting platform), and set `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_LOCATION`, and optionally `VERTEX_MODEL`. Do not put service account credentials in browser code or commit them.
