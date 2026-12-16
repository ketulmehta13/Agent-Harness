/** The worker's own test database. Separate from the API's harness_test, which the API tests truncate
 *  between tests: Vitest runs the two projects in parallel, so sharing one database would race. */
export const WORKER_TEST_DATABASE_URL =
  process.env.WORKER_TEST_DATABASE_URL || "postgresql://harness:harness@localhost:55432/harness_worker_test?schema=public";
