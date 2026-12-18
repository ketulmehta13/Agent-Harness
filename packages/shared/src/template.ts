// Task templates: a prompt with {{field}} slots, the form fields that fill them, and the agent settings the
// run uses. Shared so the dashboard's preview and the API's rendering (the one that counts) agree.
import { z } from "zod";

export const TemplateFieldSchema = z.object({
  /** Slot name used as {{name}} in the prompt. */
  name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/),
  label: z.string().min(1).max(80),
  type: z.enum(["text", "textarea", "url"]),
  required: z.boolean().default(true),
  placeholder: z.string().max(200).optional(),
  /** Prefilled example, so a new user can run the template without typing anything. */
  default: z.string().max(20_000).optional(),
  help: z.string().max(300).optional(),
  maxLength: z.number().int().min(1).max(20_000).default(2_000),
});
export type TemplateField = z.infer<typeof TemplateFieldSchema>;

/** The agent settings a template run gets when no saved agent is picked (same fields as an Agent row). */
export const TemplateAgentSchema = z.object({
  systemPrompt: z.string().max(20_000).default(""),
  model: z.string().nullable().default(null),
  tools: z.array(z.string()).default([]),
  maxSteps: z.number().int().min(1).max(200).default(30),
  allowOut: z.array(z.string()).default([]),
});
export type TemplateAgent = z.infer<typeof TemplateAgentSchema>;

export type TaskTemplate = {
  id: string;
  title: string;
  description: string;
  category: string;
  /** lucide icon name, shown on the card. */
  icon: string;
  prompt: string;
  fields: TemplateField[];
  agent: TemplateAgent;
};

/** Slot names used in a prompt, in order of first use. */
export function templateSlots(prompt: string): string[] {
  return [...new Set([...prompt.matchAll(/\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g)].map((m) => m[1]!))];
}

export type TemplateErrors = Record<string, string>;

/** Checks the form values against the fields: required, length, and https-only URLs. Empty = valid. */
export function checkTemplateValues(fields: TemplateField[], values: Record<string, string | undefined>): TemplateErrors {
  const errors: TemplateErrors = {};
  for (const f of fields) {
    const v = (values[f.name] ?? "").trim();
    if (!v) {
      if (f.required) errors[f.name] = `${f.label} is required`;
      continue;
    }
    if (v.length > f.maxLength) errors[f.name] = `${f.label} is longer than ${f.maxLength} characters`;
    else if (f.type === "url" && !isHttpsUrl(v)) errors[f.name] = `${f.label} must be an https:// URL`;
  }
  return errors;
}

function isHttpsUrl(v: string): boolean {
  try {
    return new URL(v).protocol === "https:" && !/\s/.test(v);
  } catch {
    return false;
  }
}

/**
 * Fills the {{slots}}. Values are the run owner's own input (trusted, like a typed task), trimmed; an empty
 * optional field becomes "(not given)" so the sentence still reads. Unknown slots are left as they are.
 */
export function renderTemplate(prompt: string, fields: TemplateField[], values: Record<string, string | undefined>): string {
  const known = new Map(fields.map((f) => [f.name, f]));
  return prompt.replace(/\{\{\s*([a-zA-Z][a-zA-Z0-9_]*)\s*\}\}/g, (slot, name: string) => {
    if (!known.has(name)) return slot;
    return (values[name] ?? "").trim() || "(not given)";
  });
}
