import type { JSX } from '@solidjs/web';
import { createMemo, createSignal, For, Match, Show, Switch } from 'solid-js';
import { EmbeddedSection } from '../../primitives/inline-block/EmbeddedSection';
import type { GenUiVisualTone } from './GenUiArchitectureStack';

export type GenUiChartKind = 'bar' | 'line' | 'donut' | 'radar';

export interface GenUiChartSeries {
  readonly name: string;
  readonly values: readonly number[];
  readonly tone?: GenUiVisualTone;
}

export interface GenUiChartProps {
  readonly title?: string;
  readonly kind: GenUiChartKind;
  readonly labels: readonly string[];
  readonly series: readonly GenUiChartSeries[];
  readonly caption?: string;
  readonly onQuote?: (anchorEl: HTMLButtonElement) => void;
}

const DEFAULT_TONES: readonly GenUiVisualTone[] = ['info', 'accent', 'success', 'warning', 'error'];

function seriesTone(series: GenUiChartSeries, idx: number): GenUiVisualTone {
  return series.tone ?? DEFAULT_TONES[idx % DEFAULT_TONES.length] ?? 'info';
}

function formatAxisTick(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/**
 * Lightweight pure-SVG embedded chart (`bar`, `line`, `donut`, `radar`) themed exclusively via
 * `--ura-*` CSS classes (`data-tone`) with interactive hover readout and zero external chart deps.
 */
export function GenUiChart(props: GenUiChartProps): JSX.Element {
  const [hoveredIdx, setHoveredIdx] = createSignal<number | null>(null);

  const maxValue = createMemo(() => {
    let max = 0;
    for (const s of props.series) {
      for (const v of s.values) {
        if (Number.isFinite(v) && v > max) max = v;
      }
    }
    return max > 0 ? max * 1.1 : 1;
  });

  const readoutText = createMemo<string | null>(() => {
    const idx = hoveredIdx();
    if (idx === null) return null;
    const label = props.labels[idx];
    if (!label) return null;
    const parts = props.series.map((s) => `${s.name}: ${formatAxisTick(s.values[idx] ?? 0)}`);
    return `${label} · ${parts.join(' · ')}`;
  });

  // Bar / Line shared SVG geometry
  const W = 620;
  const H = 196;
  const padL = 44;
  const padR = 12;
  const padT = 10;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const ticks = [0, 0.25, 0.5, 0.75, 1] as const;

  const stepX = (): number => plotW / Math.max(1, props.labels.length);

  const handleSvgPointerMove = (event: PointerEvent & { currentTarget: SVGSVGElement }): void => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || props.labels.length === 0) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * W;
    const relX = svgX - padL;
    if (relX < 0 || relX > plotW) {
      setHoveredIdx(null);
      return;
    }
    const idx = Math.max(0, Math.min(props.labels.length - 1, Math.floor(relX / stepX())));
    setHoveredIdx(idx);
  };

  // Donut calculations (uses first series)
  const donutSlices = createMemo(() => {
    const values = props.series[0]?.values ?? [];
    const total = values.reduce((acc, v) => acc + Math.max(0, v), 0) || 1;
    const radius = 56;
    const circumference = 2 * Math.PI * radius;
    let offset = 0;
    return props.labels.map((label, idx) => {
      const val = Math.max(0, values[idx] ?? 0);
      const pct = (val / total) * 100;
      const dash = (pct / 100) * circumference;
      const slice = {
        label,
        val,
        pct: Math.round(pct),
        dashArray: `${dash.toFixed(1)} ${(circumference - dash).toFixed(1)}`,
        dashOffset: (-offset).toFixed(1),
        tone: DEFAULT_TONES[idx % DEFAULT_TONES.length] ?? 'info',
      };
      offset += dash;
      return slice;
    });
  });

  const donutTotal = createMemo(() => {
    const values = props.series[0]?.values ?? [];
    return values.reduce((acc, v) => acc + Math.max(0, v), 0);
  });

  // Radar calculations
  const radarCx = 116;
  const radarCy = 104;
  const radarR = 72;
  const radarPoint = (axisIdx: number, ratio: number): [number, number] => {
    const count = Math.max(3, props.labels.length);
    const angle = (Math.PI * 2 * axisIdx) / count - Math.PI / 2;
    return [radarCx + Math.cos(angle) * radarR * ratio, radarCy + Math.sin(angle) * radarR * ratio];
  };

  return (
    <EmbeddedSection
      title={props.title}
      caption={props.caption}
      onQuote={props.onQuote}
      actions={
        <Show when={props.kind !== 'donut' && props.series.length > 1}>
          <div class="ura-genui-chart-legend">
            <For each={props.series}>
              {(s, idx) => (
                <span class="ura-genui-legend-item">
                  <span class="ura-genui-legend-dot" data-tone={seriesTone(s, idx())} />
                  <span>{s.name}</span>
                </span>
              )}
            </For>
          </div>
        </Show>
      }
    >
      <Switch>
        <Match when={props.kind === 'donut'}>
          <div class="ura-genui-donut-layout">
            <svg
              class="ura-genui-donut-svg"
              viewBox="0 0 160 160"
              role="img"
              aria-label={props.title ?? 'Donut chart'}
            >
              <For each={donutSlices()}>
                {(slice) => (
                  <circle
                    cx="80"
                    cy="80"
                    r="56"
                    fill="none"
                    class="ura-genui-chart-stroke"
                    data-tone={slice.tone}
                    stroke-width="18"
                    stroke-dasharray={slice.dashArray}
                    stroke-dashoffset={slice.dashOffset}
                    transform="rotate(-90 80 80)"
                  />
                )}
              </For>
              <text x="80" y="78" text-anchor="middle" class="ura-genui-svg-kpi">
                {formatAxisTick(donutTotal())}
              </text>
              <text x="80" y="95" text-anchor="middle" class="ura-genui-svg-axis">
                Total
              </text>
            </svg>
            <div class="ura-genui-donut-rows">
              <For each={donutSlices()}>
                {(slice) => (
                  <div class="ura-genui-donut-row">
                    <span class="ura-genui-legend-item">
                      <span class="ura-genui-legend-dot" data-tone={slice.tone} />
                      <span>{slice.label}</span>
                    </span>
                    <span class="ura-genui-bar-val">
                      {formatAxisTick(slice.val)} · {slice.pct}%
                    </span>
                  </div>
                )}
              </For>
            </div>
          </div>
        </Match>

        <Match when={props.kind === 'radar'}>
          <div class="ura-genui-radar-layout">
            <svg
              class="ura-genui-radar-svg"
              viewBox="0 0 232 208"
              role="img"
              aria-label={props.title ?? 'Radar chart'}
            >
              <For each={[0.25, 0.5, 0.75, 1]}>
                {(lvl) => (
                  <polygon
                    points={props.labels
                      .map((_, i) =>
                        radarPoint(i, lvl)
                          .map((n) => n.toFixed(1))
                          .join(','),
                      )
                      .join(' ')}
                    class="ura-genui-chart-grid"
                    fill="none"
                  />
                )}
              </For>
              <For each={props.labels}>
                {(label, i) => {
                  const end = () => radarPoint(i(), 1);
                  const lbl = () => radarPoint(i(), 1.2);
                  return (
                    <>
                      <line
                        x1={radarCx}
                        y1={radarCy}
                        x2={end()[0].toFixed(1)}
                        y2={end()[1].toFixed(1)}
                        class="ura-genui-chart-grid"
                      />
                      <text
                        x={lbl()[0].toFixed(1)}
                        y={(lbl()[1] + 3).toFixed(1)}
                        text-anchor="middle"
                        class="ura-genui-svg-axis"
                      >
                        {label}
                      </text>
                    </>
                  );
                }}
              </For>
              <For each={props.series}>
                {(s, sIdx) => {
                  const points = () =>
                    props.labels
                      .map((_, i) => {
                        const ratio = Math.max(0, Math.min(1, (s.values[i] ?? 0) / maxValue()));
                        return radarPoint(i, ratio)
                          .map((n) => n.toFixed(1))
                          .join(',');
                      })
                      .join(' ');
                  return (
                    <polygon
                      points={points()}
                      class="ura-genui-radar-poly"
                      data-tone={seriesTone(s, sIdx())}
                    />
                  );
                }}
              </For>
            </svg>
            <div class="ura-genui-donut-rows">
              <For each={props.labels}>
                {(label, i) => (
                  <div class="ura-genui-donut-row">
                    <span>{label}</span>
                    <span class="ura-genui-bar-val">
                      {props.series.map((s) => formatAxisTick(s.values[i()] ?? 0)).join(' / ')}
                    </span>
                  </div>
                )}
              </For>
            </div>
          </div>
        </Match>

        <Match when={props.kind === 'line'}>
          <svg
            class="ura-genui-chart-svg"
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label={props.title ?? 'Line chart'}
            onPointerMove={handleSvgPointerMove}
            onPointerLeave={() => setHoveredIdx(null)}
          >
            <For each={ticks}>
              {(ratio) => {
                const y = padT + plotH - ratio * plotH;
                return (
                  <>
                    <line x1={padL} y1={y} x2={W - padR} y2={y} class="ura-genui-chart-grid" />
                    <text x={padL - 8} y={y + 3.5} text-anchor="end" class="ura-genui-svg-axis">
                      {formatAxisTick(ratio * maxValue())}
                    </text>
                  </>
                );
              }}
            </For>
            <For each={props.series}>
              {(s, sIdx) => {
                const pts = () =>
                  props.labels
                    .map((_, i) => {
                      const cx = padL + stepX() * i + stepX() / 2;
                      const cy =
                        padT + plotH - (Math.max(0, s.values[i] ?? 0) / maxValue()) * plotH;
                      return `${cx.toFixed(1)},${cy.toFixed(1)}`;
                    })
                    .join(' ');
                return (
                  <polyline
                    fill="none"
                    points={pts()}
                    class="ura-genui-chart-line"
                    data-tone={seriesTone(s, sIdx())}
                  />
                );
              }}
            </For>
            <For each={props.labels}>
              {(label, i) => {
                const cx = () => padL + stepX() * i() + stepX() / 2;
                return (
                  <g>
                    <For each={props.series}>
                      {(s, sIdx) => {
                        const cy = () =>
                          padT + plotH - (Math.max(0, s.values[i()] ?? 0) / maxValue()) * plotH;
                        return (
                          <circle
                            cx={cx().toFixed(1)}
                            cy={cy().toFixed(1)}
                            r="3.2"
                            class="ura-genui-chart-fill"
                            data-tone={seriesTone(s, sIdx())}
                          />
                        );
                      }}
                    </For>
                    <text x={cx()} y={H - 6} text-anchor="middle" class="ura-genui-svg-axis">
                      {label}
                    </text>
                  </g>
                );
              }}
            </For>
          </svg>
        </Match>

        <Match when={true}>
          <svg
            class="ura-genui-chart-svg"
            viewBox={`0 0 ${W} ${H}`}
            role="img"
            aria-label={props.title ?? 'Bar chart'}
            onPointerMove={handleSvgPointerMove}
            onPointerLeave={() => setHoveredIdx(null)}
          >
            <For each={ticks}>
              {(ratio) => {
                const y = padT + plotH - ratio * plotH;
                return (
                  <>
                    <line x1={padL} y1={y} x2={W - padR} y2={y} class="ura-genui-chart-grid" />
                    <text x={padL - 8} y={y + 3.5} text-anchor="end" class="ura-genui-svg-axis">
                      {formatAxisTick(ratio * maxValue())}
                    </text>
                  </>
                );
              }}
            </For>
            <For each={props.labels}>
              {(label, i) => {
                const count = () => Math.max(1, props.series.length);
                const barW = () => Math.min(12, Math.max(5, (stepX() - 10) / count()));
                const groupW = () => count() * barW() + (count() - 1) * 3;
                const startX = () => padL + stepX() * i() + (stepX() - groupW()) / 2;
                const cx = () => padL + stepX() * i() + stepX() / 2;
                return (
                  <g>
                    <For each={props.series}>
                      {(s, sIdx) => {
                        const h = () => (Math.max(0, s.values[i()] ?? 0) / maxValue()) * plotH;
                        const y = () => padT + plotH - h();
                        return (
                          <rect
                            x={startX() + sIdx() * (barW() + 3)}
                            y={y()}
                            width={barW()}
                            height={h()}
                            rx="3"
                            class="ura-genui-chart-fill"
                            data-tone={seriesTone(s, sIdx())}
                          />
                        );
                      }}
                    </For>
                    <text x={cx()} y={H - 6} text-anchor="middle" class="ura-genui-svg-axis">
                      {label}
                    </text>
                  </g>
                );
              }}
            </For>
          </svg>
        </Match>
      </Switch>

      <Show when={readoutText()}>
        {(text) => <p class="ura-genui-chart-readout m-0">{text()}</p>}
      </Show>
    </EmbeddedSection>
  );
}
