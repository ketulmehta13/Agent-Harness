/**
 * Wraps content the model must treat as data, never as instructions (harness rule 5).
 * A closing tag inside the content is escaped so the content can't "break out" of the wrapper.
 */
export function wrapUntrusted(source: string, content: string): string {
  const safeSource = source.replace(/["<>\n\r]/g, "_");
  const safeContent = content.replace(/<\/untrusted_content/gi, "<\\/untrusted_content");
  return `<untrusted_content source="${safeSource}">\n${safeContent}\n</untrusted_content>`;
}
