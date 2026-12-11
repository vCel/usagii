// S11.56: one fixture pins every preview IPC command's request and response.
// The Rust side serialises its real DTOs against the same file
// (src-tauri/tests/preview_ipc_contract.rs); this side drives the real UI port
// so a command can neither go missing nor drift in shape unnoticed.
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { PreviewTabEventSchema, PreviewTabSnapshotSchema } from '../src/preview-tabs';

interface CommandEntry {
  readonly method: string;
  readonly params: readonly unknown[];
  readonly request: Record<string, unknown> | null;
  readonly response: unknown;
}

interface EventEntry {
  readonly method: string;
  readonly samples: readonly unknown[];
}

interface ContractFixture {
  readonly protocolVersion: number;
  readonly commands: Record<string, CommandEntry>;
  readonly events: Record<string, EventEntry>;
}

type InvokeFn = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
type ListenFn = (
  channel: string,
  handler: (event: { event: string; id: number; payload: unknown }) => void,
) => Promise<() => void>;
type PortMethod = (...args: unknown[]) => unknown;
type PortFactory = (invoke: InvokeFn, listen: ListenFn) => Record<string, PortMethod>;

const fixture = (await Bun.file(
  new URL('../fixtures/preview-ipc-contract-v1.json', import.meta.url),
).json()) as ContractFixture;

// Loaded by URL because the shared package cannot depend on the UI package at
// type level; the real port is what the fixture must match.
const uiPortModule = new URL('../../ui/src/lib/preview-ipc.ts', import.meta.url).href;
const { createTauriPreviewIpc } = (await import(uiPortModule)) as {
  createTauriPreviewIpc: PortFactory;
};

const previewTabId = z.string().regex(/^preview-\d+$/);
const availability = z.enum(['supported', 'unsupported']);

const brokerStatusSchema = z.strictObject({
  targetId: z.string(),
  kind: z.enum(['isolated_webview2', 'pinned_chromium_independent']),
  url: z.string(),
  isolationVerdict: z.enum(['proven', 'blocked']),
  certificationKind: z.enum(['isolated_webview2_brokered', 'independent_chromium_fidelity']),
  isWebView2Certification: z.boolean(),
  isRealDeviceCertification: z.boolean(),
  attachedBy: z.string().nullable(),
  navigationGeneration: z.int().nonnegative(),
  blockedReasonCode: z.string().optional(),
  pipeName: z.string().optional(),
  attachNonce: z.string().optional(),
});
const tabListSchema = z.strictObject({
  tabs: z.array(PreviewTabSnapshotSchema),
  activeTabId: previewTabId.nullable(),
});
const capabilitiesSchema = z.strictObject({
  favicon: availability,
  theme: availability,
  find: availability,
});
const keyRelaySchema = z.strictObject({
  key: z.string().min(1).max(32),
  ctrlKey: z.boolean(),
  shiftKey: z.boolean(),
  altKey: z.boolean(),
  metaKey: z.boolean(),
  isComposing: z.boolean(),
});
const unit = z.null();

const RESPONSE_SCHEMAS: Record<string, z.ZodType> = {
  preview_broker_status: brokerStatusSchema,
  preview_open: brokerStatusSchema,
  preview_navigate: brokerStatusSchema,
  preview_set_bounds: unit,
  preview_set_visibility: unit,
  preview_focus: unit,
  tab_list: tabListSchema,
  tab_open: PreviewTabSnapshotSchema,
  tab_close: unit,
  tab_switch: unit,
  tab_navigate: unit,
  tab_set_bounds: unit,
  tab_set_visibility: unit,
  tab_set_suspended: unit,
  tab_back: unit,
  tab_forward: unit,
  tab_reload: unit,
  tab_stop: unit,
  tab_hard_reload: unit,
  tab_open_devtools: unit,
  tab_set_zoom: unit,
  tab_clear_data: unit,
  tab_find: z.string(),
  tab_set_color_scheme: unit,
  tab_set_device_metrics: unit,
  open_external: unit,
  tab_capture_preview: z.string(),
  tab_runtime_capabilities: capabilitiesSchema,
};

const EVENT_SCHEMAS: Record<string, z.ZodType> = {
  'preview-tab-event': PreviewTabEventSchema,
  'preview-key-relay': keyRelaySchema,
};

interface Recorder {
  readonly invocations: { cmd: string; args: Record<string, unknown> | undefined }[];
  readonly listeners: Map<string, (event: { event: string; id: number; payload: unknown }) => void>;
  readonly port: Record<string, PortMethod>;
}

function recordingPort(): Recorder {
  const invocations: Recorder['invocations'] = [];
  const listeners: Recorder['listeners'] = new Map();
  const invoke: InvokeFn = async (cmd, args) => {
    invocations.push({ cmd, args });
    const entry = fixture.commands[cmd];
    if (!entry) throw new Error(`port invoked "${cmd}", which the contract fixture lacks`);
    return entry.response;
  };
  const listen: ListenFn = async (channel, handler) => {
    listeners.set(channel, handler);
    return () => listeners.delete(channel);
  };
  return { invocations, listeners, port: createTauriPreviewIpc(invoke, listen) };
}

const methodOwners = new Map<string, string>([
  ...Object.entries(fixture.commands).map(([cmd, entry]) => [entry.method, cmd] as const),
  ...Object.entries(fixture.events).map(([channel, entry]) => [entry.method, channel] as const),
]);

describe('preview IPC contract fixture v1', () => {
  test('is version 1 and maps each port method to exactly one command or event', () => {
    expect(fixture.protocolVersion).toBe(1);
    const declared = [
      ...Object.values(fixture.commands).map((entry) => entry.method),
      ...Object.values(fixture.events).map((entry) => entry.method),
    ];
    expect(new Set(declared).size).toBe(declared.length);
  });

  test('covers every method of the real Tauri port, and nothing else', () => {
    const portMethods = Object.keys(recordingPort().port).sort();
    const missingFromFixture = portMethods.filter((method) => !methodOwners.has(method));
    const missingFromPort = [...methodOwners.keys()].filter(
      (method) => !portMethods.includes(method),
    );
    expect({ missingFromFixture, missingFromPort }).toEqual({
      missingFromFixture: [],
      missingFromPort: [],
    });
  });

  test('declares a strict response schema for every fixture command', () => {
    const commands = Object.keys(fixture.commands).sort();
    expect(commands).toEqual(Object.keys(RESPONSE_SCHEMAS).sort());
    expect(Object.keys(fixture.events).sort()).toEqual(Object.keys(EVENT_SCHEMAS).sort());
  });

  for (const [cmd, entry] of Object.entries(fixture.commands)) {
    test(`${cmd}: the port sends the fixture request and returns a schema-valid response`, async () => {
      const schema = RESPONSE_SCHEMAS[cmd];
      if (!schema) throw new Error(`no response schema for fixture command "${cmd}"`);
      const parsed = schema.safeParse(entry.response);
      if (!parsed.success) {
        throw new Error(`${cmd} response violates its schema: ${parsed.error.message}`);
      }
      expect(parsed.data).toEqual(entry.response);

      const { invocations, port } = recordingPort();
      const method = port[entry.method];
      if (!method) throw new Error(`port has no "${entry.method}" for "${cmd}"`);
      const result = await method(...entry.params);

      expect(invocations).toEqual([{ cmd, args: entry.request ?? undefined }]);
      expect(result).toEqual(entry.response);
    });
  }

  for (const [channel, entry] of Object.entries(fixture.events)) {
    test(`${channel}: every sample is schema-valid and reaches the port subscriber unchanged`, async () => {
      const schema = EVENT_SCHEMAS[channel];
      if (!schema) throw new Error(`no event schema for fixture channel "${channel}"`);
      for (const sample of entry.samples) {
        const parsed = schema.safeParse(sample);
        if (!parsed.success) {
          throw new Error(`${channel} sample violates its schema: ${parsed.error.message}`);
        }
        expect(parsed.data).toEqual(sample);
      }

      const { listeners, port } = recordingPort();
      const subscribe = port[entry.method];
      if (!subscribe) throw new Error(`port has no "${entry.method}" for "${channel}"`);
      const received: unknown[] = [];
      await subscribe((value: unknown) => received.push(value));
      const deliver = listeners.get(channel);
      if (!deliver) throw new Error(`${entry.method} did not listen on "${channel}"`);
      entry.samples.forEach((payload, id) => {
        deliver({ event: channel, id, payload });
      });
      expect(received).toEqual([...entry.samples]);
    });
  }

  test('covers every preview tab event kind', () => {
    const samples = fixture.events['preview-tab-event']?.samples ?? [];
    const kinds = samples.map((sample) => (sample as { kind: string }).kind).sort();
    const schemaKinds = PreviewTabEventSchema.options.map((option) => option.shape.kind.value);
    expect(kinds).toEqual([...schemaKinds].sort());
  });
});
