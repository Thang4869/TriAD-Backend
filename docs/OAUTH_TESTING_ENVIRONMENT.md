# TriAD isolated Google OAuth testing

## Provisioned Neon resources

- Project: `triad-oauth-testing`
- Project ID: `dark-waterfall-34569331`
- Region: `aws-ap-southeast-1` (Singapore)
- Database branch: `oauth-testing`
- Branch ID: `br-sparkling-wildflower-bibp2zhp`
- This project is separate from the existing TriAD production/staging Neon project.

## Required isolated application resources

Create a dedicated backend service and frontend preview/project for this environment. Do not point either service at production or staging databases, Redis, SMTP, or OAuth credentials.

Set environment variables from `.env.oauth-testing.example` in the isolated backend service. Use a dedicated Redis instance and test SMTP sender. Generate fresh JWT and TOTP encryption secrets; never copy production secrets.

## Google Cloud Console

Create a separate OAuth 2.0 Web application client for testing.

Authorized redirect URI:
`https://<triad-oauth-testing-api-domain>/api/auth/google/callback`

Authorized JavaScript origin:
`https://<triad-oauth-testing-frontend-domain>`

Set the matching Client ID and Client Secret only in the isolated backend service's secret environment variables. Do not commit credentials.

## Database setup

Run Prisma migrations only after the isolated backend's `DATABASE_URL` points to the `oauth-testing` branch:

```powershell
npx prisma migrate deploy
npx prisma generate
```

Never run `prisma migrate reset` against staging or production.

## Acceptance scenarios

1. Google first-time registration creates one verified account.
2. Second Google sign-in resolves the same account.
3. Google email colliding with an existing password account does not silently link identities.
4. Google email belonging to a soft-deleted account redirects to account recovery.
5. Email/password registration cannot create a duplicate email while the original account is soft-deleted.
6. Email/password login and Google OAuth both reject soft-deleted accounts.
7. Restoring an approved recovery ticket restores the original user and invalidates all previous sessions.
8. TOTP remains enforced for accounts with 2FA enabled.

## Remaining manual provisioning

A Google Cloud Console owner must create the OAuth client and supply its secrets to the isolated service. A dedicated API host, frontend host, Redis and SMTP credentials are also required before real browser OAuth can run. These are intentionally not fabricated or copied from existing environments.
