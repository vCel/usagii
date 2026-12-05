import { describe, expect, test } from 'bun:test';
import net from 'node:net';

interface BrokerLineTransport {
  connect(): Promise<void>;
  sendLine(line: string): Promise<void>;
  onLine(handler: (line: string) => void): () => void;
  onClose(handler: () => void): () => void;
  close(): Promise<void>;
}

interface BrokerClientInstance {
  attach(): Promise<{ targetId: string; sessionHandle: string; isolationVerdict: 'proven' }>;
  callCdp<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<T>;
  onEvent(
    handler: (event: { method: string; params: Record<string, unknown> }) => void,
  ): () => void;
  detach(): Promise<void>;
  isAttached(): boolean;
  close(): Promise<void>;
}

interface BrokerClientModule {
  BrokerClient: new (opts: {
    transport: BrokerLineTransport;
    targetId: string;
    sessionHandle: string;
    attachNonce: string;
    requestTimeoutMs?: number;
  }) => BrokerClientInstance;
  createNamedPipeBrokerTransport(pipeName: string): BrokerLineTransport;
}

const brokerClientPath = '../src/preview/broker-client';
const cdpAdapterPath = '../src/preview/cdp-session-adapter';

async function loadBrokerClient(): Promise<BrokerClientModule> {
  return (await import(brokerClientPath)) as BrokerClientModule;
}

function makeFakeTransport(): {
  transport: BrokerLineTransport;
  sent: string[];
  emitLine: (line: string) => void;
  emitClose: () => void;
} {
  const sent: string[] = [];
  const lineListeners = new Set<(line: string) => void>();
  const closeListeners = new Set<() => void>();

  return {
    sent,
    emitLine(line) {
      for (const l of lineListeners) l(line);
    },
    emitClose() {
      for (const l of closeListeners) l();
    },
    transport: {
      async connect() {},
      async sendLine(line) {
        sent.push(line);
      },
      onLine(handler) {
        lineListeners.add(handler);
        return () => lineListeners.delete(handler);
      },
      onClose(handler) {
        closeListeners.add(handler);
        return () => closeListeners.delete(handler);
      },
      async close() {
        for (const l of closeListeners) l();
      },
    },
  };
}

describe('S5.3 BrokerClient authenticated CDP transport (RED until S5.7)', () => {
  test('attaches, correlates CDP calls, dispatches events, and detaches cleanly', async () => {
    const { BrokerClient } = await loadBrokerClient();
    const fake = makeFakeTransport();
    const client = new BrokerClient({
      transport: fake.transport,
      targetId: 'preview-1',
      sessionHandle: 'sess-1',
      attachNonce: 'nonce-12345678',
    });

    const events: Array<{ method: string; params: Record<string, unknown> }> = [];
    client.onEvent((ev) => events.push(ev));

    const attachPromise = client.attach();
    await Promise.resolve();
    const attachReq = JSON.parse(fake.sent[0] ?? '{}') as { id: string; type: string };
    expect(attachReq.type).toBe('broker.attach');
    fake.emitLine(
      JSON.stringify({
        v: 1,
        id: attachReq.id,
        type: 'broker.attach.ack',
        payload: {
          targetId: 'preview-1',
          sessionHandle: 'sess-1',
          isolationVerdict: 'proven',
        },
      }),
    );

    const ack = await attachPromise;
    expect(ack.isolationVerdict).toBe('proven');
    expect(client.isAttached()).toBe(true);

    const cdpPromise = client.callCdp<{ frameId: string }>('Page.navigate', {
      url: 'http://127.0.0.1:4173/',
    });
    await Promise.resolve();
    const cdpReq = JSON.parse(fake.sent[1] ?? '{}') as { id: string; type: string };
    expect(cdpReq.type).toBe('broker.cdp.call');

    fake.emitLine(
      JSON.stringify({
        v: 1,
        id: 'ev-1',
        type: 'broker.cdp.event',
        payload: {
          targetId: 'preview-1',
          sessionHandle: 'sess-1',
          method: 'Page.loadEventFired',
          paramsJson: JSON.stringify({ timestamp: 42 }),
        },
      }),
    );
    fake.emitLine(
      JSON.stringify({
        v: 1,
        id: cdpReq.id,
        type: 'broker.cdp.result',
        payload: {
          targetId: 'preview-1',
          sessionHandle: 'sess-1',
          resultJson: JSON.stringify({ frameId: 'frame-main' }),
        },
      }),
    );

    const cdpResult = await cdpPromise;
    expect(cdpResult).toEqual({ frameId: 'frame-main' });
    expect(events).toEqual([{ method: 'Page.loadEventFired', params: { timestamp: 42 } }]);

    const detachPromise = client.detach();
    await Promise.resolve();
    const detachReq = JSON.parse(fake.sent[2] ?? '{}') as { id: string; type: string };
    expect(detachReq.type).toBe('broker.detach');
    fake.emitLine(
      JSON.stringify({
        v: 1,
        id: detachReq.id,
        type: 'broker.attach.ack',
        payload: {
          targetId: 'preview-1',
          sessionHandle: 'sess-1',
          isolationVerdict: 'proven',
        },
      }),
    );
    await detachPromise;
    expect(client.isAttached()).toBe(false);
  });

  test('fails closed on broker.error and drop rejects pending calls cleanly', async () => {
    const { BrokerClient } = await loadBrokerClient();
    const fake = makeFakeTransport();
    const client = new BrokerClient({
      transport: fake.transport,
      targetId: 'preview-1',
      sessionHandle: 'sess-1',
      attachNonce: 'nonce-12345678',
    });

    const attachPromise = client.attach();
    await Promise.resolve();
    const attachReq = JSON.parse(fake.sent[0] ?? '{}') as { id: string };
    fake.emitLine(
      JSON.stringify({
        v: 1,
        id: attachReq.id,
        type: 'broker.error',
        payload: { code: 'already_attached', message: 'already attached' },
      }),
    );

    let caughtCode: string | undefined;
    try {
      await attachPromise;
    } catch (err) {
      if (err instanceof Error && 'code' in err && typeof err.code === 'string') {
        caughtCode = err.code;
      }
    }
    expect(caughtCode).toBe('already_attached');
    expect(client.isAttached()).toBe(false);

    const secondAttach = client.attach();
    await Promise.resolve();
    fake.emitClose();
    let disconnectCode: string | undefined;
    try {
      await secondAttach;
    } catch (err) {
      if (err instanceof Error && 'code' in err && typeof err.code === 'string') {
        disconnectCode = err.code;
      }
    }
    expect(disconnectCode).toBe('disconnected');
  });

  test('named-pipe transport round-trips NDJSON frames with a real Windows named pipe server', async () => {
    const { BrokerClient, createNamedPipeBrokerTransport } = await loadBrokerClient();
    const pipeName = `\\\\.\\pipe\\usagii-m5-client-test-${process.pid}-${Date.now()}`;
    const server = net.createServer((socket) => {
      let buf = '';
      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let idx = buf.indexOf('\n');
        while (idx !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line.length > 0) {
            const msg = JSON.parse(line) as { id: string; type: string };
            if (msg.type === 'broker.attach' || msg.type === 'broker.detach') {
              socket.write(
                `${JSON.stringify({
                  v: 1,
                  id: msg.id,
                  type: 'broker.attach.ack',
                  payload: {
                    targetId: 'preview-pipe',
                    sessionHandle: 'sess-pipe',
                    isolationVerdict: 'proven',
                  },
                })}\n`,
              );
            } else if (msg.type === 'broker.cdp.call') {
              socket.write(
                `${JSON.stringify({
                  v: 1,
                  id: msg.id,
                  type: 'broker.cdp.result',
                  payload: {
                    targetId: 'preview-pipe',
                    sessionHandle: 'sess-pipe',
                    resultJson: JSON.stringify({ value: 42 }),
                  },
                })}\n`,
              );
            }
          }
          idx = buf.indexOf('\n');
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(pipeName, resolve));
    const client = new BrokerClient({
      transport: createNamedPipeBrokerTransport(pipeName),
      targetId: 'preview-pipe',
      sessionHandle: 'sess-pipe',
      attachNonce: 'nonce-pipe-1234',
    });

    try {
      const ack = await client.attach();
      expect(ack.isolationVerdict).toBe('proven');
      const result = await client.callCdp<{ value: number }>('Runtime.evaluate', {
        expression: '42',
      });
      expect(result.value).toBe(42);
      await client.detach();
    } finally {
      await client.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('createBrokerCdpPage wraps navigate, device emulation, screenshot, eval, AX snapshot, scroll and findings', async () => {
    const { BrokerClient } = await loadBrokerClient();
    const { createBrokerCdpPage } = (await import(cdpAdapterPath)) as {
      createBrokerCdpPage(client: BrokerClientInstance): {
        navigate(url: string): Promise<{ frameId: string }>;
        applyDevice(device: Record<string, unknown>): Promise<{ recreated: boolean }>;
        captureScreenshot(): Promise<{ bytes: Uint8Array; width: number; height: number }>;
        evaluate<T>(expr: string): Promise<T>;
        getDomAccessibilitySnapshot(): Promise<readonly unknown[]>;
        getScrollPosition(): Promise<{ scrollX: number; scrollY: number }>;
        setScrollPosition(x: number, y: number): Promise<void>;
        drainFindings(): { console: readonly unknown[]; network: readonly unknown[] };
        close(): Promise<void>;
      };
    };

    const fake = makeFakeTransport();
    const client = new BrokerClient({
      transport: fake.transport,
      targetId: 'preview-cdp',
      sessionHandle: 'sess-cdp',
      attachNonce: 'nonce-cdp-1234',
    });

    const originalSend = fake.transport.sendLine.bind(fake.transport);
    fake.transport.sendLine = async (line: string) => {
      await originalSend(line);
      const req = JSON.parse(line) as {
        id: string;
        type: string;
        payload: { method?: string };
      };
      if (req.type === 'broker.attach' || req.type === 'broker.detach') {
        queueMicrotask(() =>
          fake.emitLine(
            JSON.stringify({
              v: 1,
              id: req.id,
              type: 'broker.attach.ack',
              payload: {
                targetId: 'preview-cdp',
                sessionHandle: 'sess-cdp',
                isolationVerdict: 'proven',
              },
            }),
          ),
        );
      } else if (req.type === 'broker.cdp.call') {
        const m = req.payload.method ?? '';
        let res: Record<string, unknown> = {};
        if (m === 'Page.navigate') res = { frameId: 'f1' };
        else if (m === 'Page.captureScreenshot')
          res = { data: Buffer.from([1, 2, 3, 4]).toString('base64') };
        else if (m === 'Runtime.evaluate') res = { result: { value: 'ok-eval' } };
        else if (m === 'Accessibility.getFullAXTree') res = { nodes: [{ nodeId: 'n1' }] };
        else if (m === 'Page.getLayoutMetrics') res = { visualViewport: { pageX: 12, pageY: 340 } };

        queueMicrotask(() =>
          fake.emitLine(
            JSON.stringify({
              v: 1,
              id: req.id,
              type: 'broker.cdp.result',
              payload: {
                targetId: 'preview-cdp',
                sessionHandle: 'sess-cdp',
                resultJson: JSON.stringify(res),
              },
            }),
          ),
        );
      }
    };

    await client.attach();
    const page = createBrokerCdpPage(client);

    let badNavCode: string | undefined;
    try {
      await page.navigate('http://tauri.localhost/');
    } catch (err) {
      if (err instanceof Error && 'code' in err && typeof err.code === 'string') {
        badNavCode = err.code;
      }
    }
    expect(badNavCode).toBe('forbidden_target');

    expect(await page.navigate('http://127.0.0.1:4173/')).toEqual({ frameId: 'f1' });
    expect(
      await page.applyDevice({
        presetId: 'desktop-1280',
        labelKey: 'preview.device.desktop1280',
        viewportWidth: 1280,
        viewportHeight: 800,
        deviceScaleFactor: 2,
        userAgent: 'UA',
        orientation: 'landscape',
        hasTouch: false,
        isMobile: false,
      }),
    ).toEqual({ recreated: true });
    const shot = await page.captureScreenshot();
    expect(Array.from(shot.bytes)).toEqual([1, 2, 3, 4]);
    expect(shot.width).toBe(2560);
    expect(await page.evaluate<string>('document.title')).toBe('ok-eval');
    expect(await page.getDomAccessibilitySnapshot()).toEqual([{ nodeId: 'n1' }]);
    await page.setScrollPosition(12, 340);
    expect(await page.getScrollPosition()).toEqual({ scrollX: 12, scrollY: 340 });

    fake.emitLine(
      JSON.stringify({
        v: 1,
        id: 'ev-con',
        type: 'broker.cdp.event',
        payload: {
          targetId: 'preview-cdp',
          sessionHandle: 'sess-cdp',
          method: 'Runtime.consoleAPICalled',
          paramsJson: JSON.stringify({ type: 'warning', args: ['hi'] }),
        },
      }),
    );
    fake.emitLine(
      JSON.stringify({
        v: 1,
        id: 'ev-net',
        type: 'broker.cdp.event',
        payload: {
          targetId: 'preview-cdp',
          sessionHandle: 'sess-cdp',
          method: 'Network.responseReceived',
          paramsJson: JSON.stringify({ response: { url: 'http://127.0.0.1:4173/', status: 500 } }),
        },
      }),
    );
    const findings = page.drainFindings();
    expect(findings.console).toHaveLength(1);
    expect(findings.network).toHaveLength(1);
    await page.close();
  });
});
