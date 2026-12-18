// The built-in templates. Upserted by id when the API starts, so editing one here updates it everywhere
// (and a fresh database gets them with no extra seed step). Each one fits the harness's sandbox: tools it
// has, and only the hosts it needs on the egress allowlist.
import type { PrismaClient } from "@harness/db";
import type { TaskTemplate } from "@harness/shared";

const SAMPLE_REPO = "https://github.com/pallets/markupsafe";
const GIT_HOSTS = ["github.com", "codeload.github.com"];
const PYTHON_HOSTS = ["pypi.org", "files.pythonhosted.org"];

export const BUILT_IN_TEMPLATES: TaskTemplate[] = [
  {
    id: "fix-failing-tests",
    title: "Fix failing tests",
    description: "Clone a Python repo, run its test suite, fix what fails and commit the fix on a branch.",
    category: "Code",
    icon: "wrench",
    prompt:
      "Clone {{repoUrl}} and check out {{branch}}. Install it with its test dependencies and run the test suite.\n" +
      "If tests fail, find the cause and fix the code (not the tests, unless a test is clearly wrong). Re-run until the suite passes.\n" +
      "Commit the fix on a new branch named agent/fix-tests with git_commit. Do not push.\n" +
      "Extra notes: {{notes}}\n" +
      "Finish with: what failed, why, what you changed (files + one line each), and the final test result.",
    fields: [
      { name: "repoUrl", label: "Repository URL", type: "url", required: true, default: SAMPLE_REPO, placeholder: "https://github.com/owner/repo", maxLength: 300 },
      { name: "branch", label: "Branch", type: "text", required: false, default: "main", placeholder: "main", maxLength: 100 },
      { name: "notes", label: "Notes for the agent", type: "textarea", required: false, placeholder: "e.g. only the tests under tests/unit", maxLength: 2_000 },
    ],
    agent: { systemPrompt: "Prefer the smallest fix that makes the tests pass. Never commit secrets.", model: null, tools: [], maxSteps: 40, allowOut: [...GIT_HOSTS, ...PYTHON_HOSTS] },
  },
  {
    id: "explain-codebase",
    title: "Explain a codebase",
    description: "Read a repository and write a guide: what it does, how it's laid out, and where to start.",
    category: "Code",
    icon: "book-open",
    prompt:
      "Clone {{repoUrl}} (shallow is fine) and read enough of it to explain it to a new contributor.\n" +
      "Focus: {{focus}}\n" +
      "Write ONBOARDING.md in the repo root with: what the project does, the main folders and what lives in each, " +
      "how a request or call flows through the code, how to run it and its tests, and 3 good first files to read. " +
      "Quote file paths. Then give the same guide as your final answer.",
    fields: [
      { name: "repoUrl", label: "Repository URL", type: "url", required: true, default: SAMPLE_REPO, placeholder: "https://github.com/owner/repo", maxLength: 300 },
      { name: "focus", label: "What to focus on", type: "text", required: false, placeholder: "e.g. the escaping logic", maxLength: 300 },
    ],
    agent: { systemPrompt: "Read before you write. Every claim about the code should point at a file.", model: null, tools: ["bash", "read_file", "write_file"], maxSteps: 30, allowOut: GIT_HOSTS },
  },
  {
    id: "release-notes",
    title: "Release notes from git history",
    description: "Turn a repo's recent commits into readable release notes, grouped by kind of change.",
    category: "Writing",
    icon: "scroll-text",
    prompt:
      "Clone {{repoUrl}} with full history. List the commits from the last {{days}} days on the default branch " +
      "(use git log; if there are none, use the last 30 commits instead and say so).\n" +
      "Write release notes for {{audience}}: group into Features, Fixes, and Other; one line per change in plain words; " +
      "merge commits that belong together; skip pure formatting and CI noise. Save them as RELEASE_NOTES.md and give them as your final answer.",
    fields: [
      { name: "repoUrl", label: "Repository URL", type: "url", required: true, default: SAMPLE_REPO, placeholder: "https://github.com/owner/repo", maxLength: 300 },
      { name: "days", label: "How many days back", type: "text", required: true, default: "90", maxLength: 4 },
      { name: "audience", label: "Written for", type: "text", required: false, default: "users of the library", maxLength: 100 },
    ],
    agent: { systemPrompt: "", model: null, tools: ["bash", "read_file", "write_file"], maxSteps: 20, allowOut: GIT_HOSTS },
  },
  {
    id: "analyze-csv",
    title: "Analyze a CSV",
    description: "Paste a CSV and a question: the agent loads it with Python, checks the data, and answers with numbers.",
    category: "Data",
    icon: "table",
    prompt:
      "Here is a CSV file. Save it as data.csv exactly as given:\n\n{{csv}}\n\n" +
      "Load it with Python (the standard csv module is enough; no network). First check it: row count, columns, missing or odd values. " +
      "Then answer: {{question}}\n" +
      "Show the key numbers in a small table, say how you computed them, and save the script as analysis.py.",
    fields: [
      {
        name: "csv",
        label: "CSV data",
        type: "textarea",
        required: true,
        maxLength: 20_000,
        default:
          "month,region,orders,revenue\n2026-01,North,120,8400\n2026-01,South,95,6175\n2026-02,North,134,9380\n2026-02,South,88,5720\n2026-03,North,151,10570\n2026-03,South,102,6630",
      },
      { name: "question", label: "Question", type: "textarea", required: true, default: "Which region grew faster from January to March, and what is the average order value per region?", maxLength: 1_000 },
    ],
    agent: { systemPrompt: "Check the data before you trust it. Round money to 2 decimals.", model: null, tools: ["bash", "read_file", "write_file"], maxSteps: 20, allowOut: [] },
  },
  {
    id: "python-script",
    title: "Write and test a Python script",
    description: "Describe a small tool; the agent writes it, adds tests, runs them, and shows you the result.",
    category: "Code",
    icon: "terminal",
    prompt:
      "Write a Python 3 script that does the following:\n{{spec}}\n\n" +
      "Example input or usage: {{example}}\n" +
      "Use only the standard library. Put the logic in functions, add a test file using unittest with at least 3 cases " +
      "(including an edge case), and run the tests until they pass. Then run the script once on the example and show the output. " +
      "Final answer: the script, how to run it, and the test result.",
    fields: [
      { name: "spec", label: "What should it do?", type: "textarea", required: true, default: "Read a list of dates in mixed formats (2026-03-01, 01/03/2026, March 1 2026) and print them sorted, normalized to YYYY-MM-DD.", maxLength: 4_000 },
      { name: "example", label: "Example", type: "textarea", required: false, default: "March 5 2026, 2026-01-17, 02/02/2026", maxLength: 2_000 },
    ],
    agent: { systemPrompt: "", model: null, tools: ["bash", "read_file", "write_file"], maxSteps: 25, allowOut: [] },
  },
];

/** Inserts or refreshes the built-in templates. Safe to run on every start. */
export async function ensureTemplates(db: PrismaClient): Promise<void> {
  for (const [i, t] of BUILT_IN_TEMPLATES.entries()) {
    const data = { title: t.title, description: t.description, category: t.category, icon: t.icon, prompt: t.prompt, fields: t.fields, agent: t.agent, sortOrder: i };
    await db.template.upsert({ where: { id: t.id }, create: { id: t.id, ...data }, update: data });
  }
}
