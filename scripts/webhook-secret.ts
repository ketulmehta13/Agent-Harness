// Prints a new GitHub webhook secret and the rotation steps. Nothing is changed: you paste the value
// yourself, so the secret only ever lives in your .env and in GitHub's webhook settings.
// Usage: pnpm webhook-secret
import { randomBytes } from "node:crypto";

// 32 random bytes = 256 bits, the same strength as the HMAC-SHA256 it keys.
const secret = randomBytes(32).toString("hex");

console.log(`New webhook secret:\n\n  ${secret}\n`);
console.log(`Rotation, with no lost deliveries:
  1. In .env: move the current GITHUB_WEBHOOK_SECRET value to GITHUB_WEBHOOK_SECRET_PREVIOUS,
     and set GITHUB_WEBHOOK_SECRET to the new value above. Restart the API (pnpm api).
     The API now accepts both.
  2. On GitHub: repo -> Settings -> Webhooks -> your webhook -> Edit -> Secret: paste the new value -> Update webhook.
  3. Check: Recent Deliveries -> Redeliver one; it should get 200. The API logs
     "signed with GITHUB_WEBHOOK_SECRET_PREVIOUS" only for deliveries still using the old secret.
  4. When those log lines stop (wait for GitHub's retries, about an hour), remove GITHUB_WEBHOOK_SECRET_PREVIOUS
     from .env and restart the API. From then on only the new secret is accepted.`);
