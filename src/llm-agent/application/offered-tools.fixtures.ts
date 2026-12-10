/**
 * llm-cost-caching S2(2) (test fixture): every wired tool is declared on
 * every turn (stable prompt prefix); the ones that apply in the state are
 * the callable ones, sent as OpenAI `allowed_tools`. This returns the tool
 * names the model can call in one captured generateText call: the declared
 * tools, narrowed to the allowed list when there is one.
 */
export function offeredTools(
  params:
    | {
        tools?: Record<string, unknown>;
        providerOptions?: unknown;
      }
    | undefined,
): string[] {
  const declared = Object.keys(params?.tools ?? {});
  const allowed = (
    params?.providerOptions as
      | { openai?: { allowedTools?: { toolNames?: readonly string[] } } }
      | undefined
  )?.openai?.allowedTools?.toolNames;
  return allowed === undefined
    ? declared
    : declared.filter((name) => allowed.includes(name));
}

/** The declared tools the model cannot call in that call. */
export function unavailableTools(
  params:
    | {
        tools?: Record<string, unknown>;
        providerOptions?: unknown;
      }
    | undefined,
): string[] {
  const offered = new Set(offeredTools(params));
  return Object.keys(params?.tools ?? {}).filter((name) => !offered.has(name));
}
