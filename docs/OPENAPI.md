# OpenAPI contract artifact

TriAD publishes a **static API contract** at [openapi.json](openapi.json). It is generated from the Swagger annotations maintained beside the route modules.

## Regenerate and verify

From the repository root:

```bash
npm ci
npm run openapi:export
npm run test:contract
```

The exporter writes `docs/openapi.json` and pins its server URL to `http://localhost:5000`. It deliberately ignores `API_URL` and other hosting environment values so a local export cannot accidentally advertise a production origin.

The current artifact contains 36 documented `/api/*` paths and the Bearer JWT / refresh-cookie security schemes. Admin and user-specific operations remain protected by their documented authentication requirements.

## Security and deployment boundary

- `/api/docs` is mounted for local development only; the production application does not register Swagger UI or `/metrics`.
- The JSON file is a contract document, not a running API, public demo, health endpoint, or proof of deployment.
- Publishing the contract does not grant access to protected routes or disclose credentials.
- Do not add tokens, secrets, real user data, private hostnames, or production-only operational endpoints to the specification.

For the reviewer workflow and verified CI artifacts, see [Portfolio evidence](PORTFOLIO_EVIDENCE.md).
