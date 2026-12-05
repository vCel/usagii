/**
 * @primitive GenUI semantic tool schemas (engine, dependency-free).
 * @invariants Single source of truth for the three Tier 2 semantic tool JSON schemas
 * (`ask_user_choice`, `request_user_form`, `render_diagram`), deep-frozen and in fixed catalog
 * order. Imports nothing heavy (no tokenizer, no Zod) so the `--mcp-spawn-bridge` stdio process can
 * load it cheaply. `catalog-compiler.ts` serves these exact objects in the `guided-tools` bundle;
 * `buildGenUiMcpTools` projects them onto MCP `tools/list` descriptors without copying or editing a
 * schema, so the budgeted catalog and the MCP bridge can never drift.
 * @consumers `catalog-compiler.ts` (`guided-tools` bundle), `mcp-spawn-bridge.ts`
 * (`usagii-subagents` MCP server), genui tests
 */

export interface SemanticUiTool {
  readonly type: 'function';
  readonly function: {
    readonly name: string;
    readonly parameters: Readonly<Record<string, unknown>>;
  };
}

const string = { type: 'string' };
const array = (items: object) => ({ type: 'array', items });
const object = (properties: object, required: string[]) => ({
  type: 'object',
  properties,
  required,
});
const tool = (name: string, parameters: Record<string, unknown>): SemanticUiTool => ({
  type: 'function',
  function: { name, parameters },
});

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** The three Tier 2 semantic tools, deep-frozen, in catalog order. */
export const GENUI_SEMANTIC_TOOLS: readonly SemanticUiTool[] = deepFreeze([
  tool(
    'ask_user_choice',
    object(
      {
        q: string,
        opts: array(object({ id: string, label: string, desc: string }, ['id', 'label'])),
      },
      ['q', 'opts'],
    ),
  ),
  tool(
    'request_user_form',
    object(
      {
        title: string,
        fields: array(
          object(
            {
              name: string,
              label: string,
              type: { type: 'string', enum: ['text', 'number', 'select', 'boolean'] },
              def: {},
              opts: array(string),
            },
            ['name', 'label', 'type'],
          ),
        ),
      },
      ['title', 'fields'],
    ),
  ),
  tool(
    'render_diagram',
    object(
      {
        kind: { type: 'string', enum: ['flowchart', 'sequence', 'er'] },
        code: string,
      },
      ['kind', 'code'],
    ),
  ),
]);

/** Short MCP `tools/list` descriptions (MCP-only; never part of the budgeted catalog bundle). */
const MCP_DESCRIPTIONS: Readonly<Record<string, string>> = {
  ask_user_choice:
    'Shows the user a single-choice card and blocks until they pick an option (or the turn is aborted). Returns {"choiceId","label"}.',
  request_user_form:
    'Shows the user a form card (text|number|select|boolean fields) and blocks until they submit (or the turn is aborted). Returns {"values":{...}}.',
  render_diagram:
    'Renders a flowchart, sequence or ER diagram (Mermaid code) inline for the user. Returns immediately.',
};

export interface GenUiMcpToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

/**
 * @primitive buildGenUiMcpTools
 * @invariants Projects `GENUI_SEMANTIC_TOOLS` onto MCP `tools/list` descriptors
 * `{ name, description, inputSchema }` in catalog order, filtered to `names` (all three when
 * omitted). `inputSchema` is the identical frozen schema object, never a copy.
 * @consumers `createMcpSpawnBridgeHandler` (`usagii-subagents`), genui tests
 */
export function buildGenUiMcpTools(names?: Iterable<string>): readonly GenUiMcpToolDescriptor[] {
  const wanted = names === undefined ? undefined : new Set(names);
  return GENUI_SEMANTIC_TOOLS.filter(
    (t) => wanted === undefined || wanted.has(t.function.name),
  ).map((t) => ({
    name: t.function.name,
    description: MCP_DESCRIPTIONS[t.function.name] ?? t.function.name,
    inputSchema: t.function.parameters,
  }));
}
