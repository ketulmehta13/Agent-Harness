/** A separate database, so tests can truncate tables without touching dev data. */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL || "postgresql://harness:harness@localhost:55432/harness_test?schema=public";
