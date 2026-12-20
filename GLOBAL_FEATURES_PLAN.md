# Global feature implementation plan — Heart

## Scope accepted
1. Email verification
2. Password recovery
3. Internationalization
4. Anti-fraud / fake-profile protection
5. Paid subscriptions
6. Push notifications
7. Automated photo moderation

## Foundation added in this build
- Idempotent database schema extensions in `server/db.js`:
  - `users.email_verified`, `users.locale`, `users.risk_score`, `users.subscription_tier`
  - hashed, expiring, single-use `auth_tokens`
  - `push_subscriptions`
  - `billing_subscriptions`
  - `moderation_jobs`
  - `abuse_signals`
- Initial translation dictionaries for English, Russian, German, Spanish and French under `server/public/i18n/`.
- `server/.env.example` lists integration secrets without including real credentials.

## Important: foundation is not a finished feature
No email, billing, push, or AI moderation provider has been connected. The schema alone does not send emails, collect payments, deliver notifications, or make moderation decisions. Those runtime routes and UI flows still need implementation and provider credentials. Do not market or enable these features until they are tested end-to-end.

## Recommended implementation order

### Phase A — account security (first)
- Registration creates an unverified account and sends a signed, random, single-use email confirmation link.
- Store only SHA-256 token hashes; expire verification links after 24 hours.
- Require verified email before profile discovery, likes, and messaging; allow resend with rate limits.
- Password recovery always returns the same generic response to prevent account enumeration.
- Reset links are single-use, expire after 30 minutes, and invalidate existing sessions by incrementing a token version or rotating a per-user auth secret.
- SMTP secrets remain server-side.

### Phase B — localization
- Languages: English (default), Russian, Ukrainian, German, Spanish, French.
- Use locale negotiation only as an initial suggestion; provide a visible language selector.
- Store user locale (profile preference is now persisted for en/ru/uk/de/es/fr); next localize all UI strings, validation errors, date/number formatting, email templates, legal copy, and push messages.
- Keep legal documents separate per applicable jurisdiction; translating a template is not legal review.

### Phase C — fake-profile and abuse protection
- Add signup and login rate limits, email verification, device/IP velocity signals, duplicate-photo perceptual hashes, report thresholds and moderator queues.
- Risk scores must be explainable and used for review/step-up checks, not automatic permanent bans by themselves.
- Avoid collecting invasive device fingerprints. Apply retention limits to IP/security logs.
- Provide appeals and human review.

### Phase D — subscriptions
- Start with a free tier and one optional Premium tier.
- Suggested Premium benefits: additional daily likes, advanced filters, undo, and visibility controls. Do not sell guaranteed matches.
- Stripe Checkout + verified webhook events; entitlement changes must be based on webhook signatures, never a client claim.
- Support cancellation, refunds, tax/VAT handling, localized prices, and consumer-rights requirements. Check provider availability and restricted-country rules before launch.

### Phase E — push
- Web Push first for the website using VAPID; mobile push later through APNs/FCM.
- Ask for opt-in only after a clear user action. Store subscription endpoints securely, remove expired endpoints, and never put message contents or sensitive profile details in push payloads.

### Phase F — image moderation
- Validate file signatures, decode/re-encode images, strip EXIF metadata, enforce size/dimension limits.
- Send new profile photos to a moderation provider before public display; quarantine pending files.
- Keep automated results as triage signals. Human review for borderline cases and appeals.
- Selfies used for identity verification are sensitive biometric-adjacent data: restrict access, minimize retention, and do not repurpose them for model training.

## Product decisions to confirm before enabling payments
- Free/Premium benefits and monthly/yearly prices.
- Countries where paid subscriptions will be offered.
- Merchant of record / tax setup and refund policy.
- Whether Apple/Google in-app purchases are needed for native mobile apps.

## Security / legal gate
For a worldwide dating service, do not claim global legal compliance based on a single privacy policy. Before public launch, map target countries, lawful bases, age assurance, data retention, deletion, cross-border transfers, consumer subscription rules, payment taxes, and app-store rules. Have qualified counsel review the final policies and flows.
