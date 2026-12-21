// Ports and URLs of the E2E stack. Different from the dev ports (3000/4000), so both can run at once.
export const WEB_PORT = 3100;
export const API_PORT = 4100;
export const MOCK_LLM_PORT = 4110;
export const WORKER_HEALTH_PORT = 4120;
export const WEB_URL = `http://localhost:${WEB_PORT}`;
export const API_URL = `http://localhost:${API_PORT}`;
/** A database of its own, next to the dev and unit-test ones. */
export const E2E_DATABASE_URL =
  process.env.E2E_DATABASE_URL || "postgresql://harness:harness@localhost:55432/harness_e2e?schema=public";
