/** A tool call requested by the model. `id` is the provider's id, echoed back in the result. */
export type ToolCall = { id: string; name: string; input: unknown };

/** Provider-neutral tool definition: name, description and a JSON Schema for the input. */
export type ToolSchema = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export type ToolResult = { toolCallId: string; output: string; isError: boolean };

/**
 * Provider-neutral conversation message. History is append-only.
 * - `assistant.providerData` is the provider's raw response content (e.g. Claude thinking blocks)
 *   that must be replayed unchanged on the next call. The harness never inspects it.
 */
export type Msg =
  | { role: "user"; content: string }
  | { role: "assistant"; text?: string; toolCalls?: ToolCall[]; providerData?: unknown }
  | { role: "tool"; results: ToolResult[] };
