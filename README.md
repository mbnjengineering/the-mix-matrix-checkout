# The Mix Matrix checkout + project payments

The existing Carrd-linked Netlify checkout is preserved. The optional project-payment upgrade adds a private balance page per project and a studio-only dashboard. It uses the existing Stripe account and Netlify Blobs; no separate subscription or database configuration is prescribed. Netlify usage and Stripe processing charges still apply.

## Existing rates and automatic discounts (unchanged)
- Multi track/Stem mixing: $300/song (mastering included)
- 2track mixing: $175/song (mastering included)
- Mastering only: $50/song
- Dolby-Atmos: $300/song
- 3–4 mix songs: 5% off the entire project; 5+ mix songs: 15% off the entire project.
- For 1–2 mix songs, paired Dolby Atmos add-on quantities receive 5% off. Unpaired Dolby quantities do not. Volume and add-on discounts never stack.
- No Stripe promotional codes are enabled; the existing automatic bundle logic remains the source of truth.

The catalog in `netlify/functions/lib/catalog.mjs` calculates prices in integer cents on the server. Each project locks its quote once created, so later price changes never affect existing balances.

## Payment workflow

With project payments enabled, new clients select pay in full, a 50% deposit, or a flexible amount. They create the project and open its private link before proceeding to Stripe. Subsequent payments are made through the *same* link, not by booking again. An amount of at least $0.50 is required for each Stripe payment; no remainder under $0.50 is permitted. Work is eligible to start only after cumulative confirmed payments reach the 50% deposit, and final deliverables are eligible only at full payment. These are dashboard indicators; the engineer must still confirm files, scheduling, approval, and actual delivery. The site does not release audio automatically.

The owner-only dashboard at `/admin.html` lists all recorded projects, payments, deposits, and remaining balances; has search/status filtering, CSV export, a $2,000 monthly collection goal, custom project quotes, and a manual ledger option for money already received outside this checkout. External entries require a reference and received date and can be voided as ledger corrections. This does not create a payment or refund. Owner-recorded entries are distinct from Stripe-verified entries. A reminder button drafts a client email; it never automatically sends one.

Each project link contains an unguessable, project-scoped token. Anyone who receives it can view that specific project's details and pay. Keep it private; do not post publicly. Clients can copy/bookmark it. The owner can recover it from the dashboard and send it to the client. If the project-link secret is rotated, existing links and in-progress booking keys change; do not rotate casually.

Stripe Checkout collects payment securely. Netlify Blobs stores quotes and the per-project payment-attempt ledger with strong reads and conditional updates. One payment attempt per project is reserved before Stripe is called, with an idempotency key; duplicate requests reuse the attempt rather than opening separate independent payment sessions. Credit is based on the Stripe session, PaymentIntent and charge, not a browser redirect. Refunds update the remaining balance, and disputed/mismatched payments trigger review and pause payment eligibility. A rare interrupted reservation that cannot be recovered is deliberately blocked rather than allowing a potentially duplicate charge; review in Stripe/Netlify before clearing it. Never release deliverables based only on a checkout redirect.

## Deployment checklist — test before enabling production

**Current production behavior stays unchanged by default.** Until `PROJECT_PAYMENTS_ENABLED=true`, the legacy full-pay checkout works at the same address and the new client-payment features remain hidden in production. If the feature flag is on but required project credentials are missing or structurally invalid, the customer-facing production page retains the legacy full-payment flow until the configuration is complete. A Netlify Deploy Preview with the flag off or incomplete configuration displays the proposed payment choices but disables checkout for safe review. Do not turn on the flag before every other setting, test-mode test and approval is complete.

1. Open the review branch or draft PR in GitHub. Use Netlify's Deploy Preview or a separate test project linked to the branch. The existing public address is https://themixmatrixcheckout.netlify.app/.
2. In Netlify **Project configuration → Environment variables**, set these for the *Functions* scope when granular scopes are available; otherwise keep the plan's default secret-compatible scopes, including Functions. Choose **Different value for each deploy context** and fill **Deploy Previews only** for all new test settings. Keep existing production variables untouched. Use test-only values in Deploy Previews. Do not show any secret to ChatGPT or commit them to GitHub.

| Variable | Value |
| --- | --- |
| `STRIPE_SECRET_KEY` | Legacy checkout Stripe key. Leave unchanged for safe rollback. |
| `MIX_MATRIX_STRIPE_LIVE_KEY` | Dedicated restricted Stripe live key (`rk_live_`), Production only; Checkout Sessions Write, Payment Intents and Charges and Refunds Read. |
| `MIX_MATRIX_STRIPE_TEST_KEY` | Dedicated restricted Stripe test key (`rk_test_`), Deploy Previews only. |
| `SITE_URL` | Existing production origin, https://themixmatrixcheckout.netlify.app/. Leave unchanged during preview testing. |
| `MIX_MATRIX_PREVIEW_URL` | Exact preview origin (e.g. https://deploy-preview-1--themixmatrixcheckout.netlify.app), Deploy Previews only. |
| `MIX_MATRIX_PROJECT_SECRET` | Independently generated random 32-byte (64 hex character) secret; keep in approved secret storage. |
| `MIX_MATRIX_ADMIN_KEY` | Different random 32-byte (64 hex character) access key. Save in your password manager, not in GitHub. This is entered on the private dashboard. |
| `MIX_MATRIX_STRIPE_LIVE_WEBHOOK_SECRET` | Signing secret (`whsec_`) from the dedicated live webhook endpoint, Production only. |
| `MIX_MATRIX_STRIPE_TEST_WEBHOOK_SECRET` | Signing secret (`whsec_`) from the test webhook endpoint, Deploy Previews only. |
| `PROJECT_PAYMENTS_ENABLED` | Set to `true` only for the deployment context intended to use the new system. |

Netlify's new request-based Functions API supplies the Blobs runtime context. No public API key or database connection string is added. Test and live records use different Blobs store names. Preview deployments fail closed if a live Stripe key is configured or the request origin and configured site origin differ. Live payments are limited to the verified existing Netlify production address.

3. In the matching Stripe test dashboard, create a webhook event destination for:
   `https://YOUR-TEST-PREVIEW/.netlify/functions/stripe-webhook`
   Select these event types: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.updated`, and `charge.dispute.closed`. Copy its signing secret securely to Netlify. The webhook verifies its signature and mode, then re-reads Stripe data to avoid trusting stale event payloads. Stripe receipts depend on account configuration; the PaymentIntent also sets the client's receipt email. Client/admin pages support explicit balance refresh.
4. Enable the flag in test context only; retry the latest **Deploy Preview** build (or push a test-branch change) so the new settings take effect. Do not retry or publish a production deploy for testing.
5. Verify on mobile and desktop:
   - 5 stem mixes = $1,500 subtotal, $225 savings, $1,275 locked total; deposit $637.50.
   - Select flexible amount $200, create a project, copy its private link. Complete Stripe Checkout using Stripe's test card from https://docs.stripe.com/testing.
   - Verify project shows $200 paid, $437.50 deposit remaining, $1,075 balance. Confirm the same in the dashboard. Test repeat payment through the link, not a new booking.
   - Make another test payment of $437.50, confirm deposit status changes to met but $637.50 remains outstanding. Pay the remaining balance and confirm paid in full.
   - Cancel a pending Checkout and restart with a different amount; verify no money was credited. Test concurrent/duplicate payment requests, invalid and over-balance amounts, partial/full refunds, a failed payment, and a test webhook with an invalid signature. Confirm one Stripe session is active at a time.
   - Try accessing the dashboard without the key, and a project with an invalid token; both must refuse access. Test a custom quote and an owner-recorded historical payment.
   - Confirm no real transactions or real client emails have been generated in testing.
6. After reviewing and approving, configure the dedicated restricted live Stripe key, live webhook signing secret, independent project and admin secrets, and enable the flag in Production only. Use the webhook endpoint `https://themixmatrixcheckout.netlify.app/.netlify/functions/stripe-webhook` with the same event list. Leave the legacy credentials unchanged. Merge the branch only after these settings are in place; verify the production site loads correct prices and owner dashboard. Run a real live transaction only with explicit approval.

### Previous clients

Pre-upgrade Stripe payments are not automatically migrated. For an existing project, create a custom project quote for the original agreed total and record each earlier verified receipt once with a unique reference. Share that project's private link for future payment. Do not re-charge receipts already paid.

### Maintenance and testing

`npm test` runs automated tests for pricing, deposit calculation, partial/duplicate/async payments, project-link authorization, refund and dispute behavior, historical payment recording, and retries with simulated Stripe and Blob services. It does not run actual Stripe payments against your account. Netlify/Stripe test-mode integration and a visual check are mandatory before activation.

Keep the dashboard access key private. Use the dashboard to reconcile individual Stripe records; an automated webhook retry or explicit verification is needed if a delivery fails. Monthly totals use payment dates in America/New_York and current net credits, so they are not fee-adjusted payout or accounting statements. For growing volume, monitor Netlify usage and migrate project lists to an indexed database if needed. Configure abuse/rate limiting appropriate to your site's traffic before broad public promotion. Back up records and retain Stripe as authoritative evidence of transactions.

No new recurring email service, Airtable or Make account is required. Reminder sending remains your decision.

If the dashboard reports an incomplete setup, correct the named production setting in Netlify and rebuild. The setup check reports setting names and validation conditions only, never secret values.

### Studio deadlines (private)
The dashboard's **Studio workload** shows overdue, upcoming and unscheduled open projects. Open **Details**, choose a work status and optional date, and save. Older projects start as Not scheduled; no dates are guessed. Deadline/work status is admin-only, independent of the verified payment status and deposit/final-payment eligibility. No client email, payment or automatic delivery is triggered. Use **Add to Google Calendar** after saving to prefill a private all-day event, choose your Mix Matrix calendar, and save it there with 3-day and 1-day reminders. The link does not sync future date/status changes; edit or remove the existing calendar event when work changes or is complete. Calendar details do not contain client payment links, emails, balances, or guests.
