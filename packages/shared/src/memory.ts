// Limits for long-term memory, shared by the worker's memory pass, the API and the /memory page,
// so a fact the user saves by hand obeys the same rules as one the agent saves.

/** Size of one profile fact. */
export const FACT_MAX_CHARS = 500;
/** Total size of all profile facts for one user (they all go into every run's first message). */
export const FACTS_CAP_CHARS = 4_000;
/** One log entry. */
export const EVENT_MAX_CHARS = 2_000;
/** A skill's playbook text (loaded on demand with read_skill, so it can be longer). */
export const SKILL_MAX_CHARS = 20_000;
/** A skill's one-line description, shown in every run's system prompt. */
export const SKILL_DESCRIPTION_MAX_CHARS = 200;

/** Skill names are what the model passes to read_skill: plain file-like names, never paths. */
export const SKILL_NAME = /^[a-z0-9][a-z0-9_-]{0,59}$/;
