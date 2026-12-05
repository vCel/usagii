import { For, type JSX, Show } from 'solid-js';
import type { GenUiVisualTone } from './GenUiArchitectureStack';

export interface GenUiStepItem {
  readonly title: string;
  readonly description?: string;
  readonly badge?: string;
  readonly tone?: GenUiVisualTone;
}

export interface GenUiStepsProps {
  readonly title?: string;
  readonly items: readonly GenUiStepItem[];
}

function visibleStepBadge(badge: string | undefined, stepNumber: number): string | undefined {
  const trimmed = badge?.trim();
  if (!trimmed) return undefined;
  const ordinalMatch = /^(?:step\s+|#)?0*(\d+)\.?$/i.exec(trimmed);
  if (ordinalMatch && Number.parseInt(ordinalMatch[1] ?? '', 10) === stepNumber) {
    return undefined;
  }
  return trimmed;
}

/**
 * Renders a numbered vertical lifecycle/process rail directly on the chat canvas with connecting
 * line, titles, descriptions, and slim inline tone tags. Suppresses redundant ordinal badges
 * (e.g. `"1"`, `"#1"`, `"Step 1"`) that duplicate the left rail's auto-numbering.
 */
export function GenUiSteps(props: GenUiStepsProps): JSX.Element {
  return (
    <div class="ura-genui-bare">
      <Show when={props.title}>{(title) => <div class="ura-genui-title">{title()}</div>}</Show>
      <ol class="ura-genui-steps">
        <For each={props.items}>
          {(step, index) => (
            <li class="ura-genui-step">
              <div class="ura-genui-step-rail" aria-hidden="true">
                <span class="ura-genui-step-num">{index() + 1}</span>
                <Show when={index() < props.items.length - 1}>
                  <span class="ura-genui-step-line" />
                </Show>
              </div>
              <div class="ura-genui-step-body">
                <div class="ura-genui-step-head">
                  <span class="ura-genui-step-title">{step.title}</span>
                  <Show when={visibleStepBadge(step.badge, index() + 1)}>
                    {(b) => (
                      <span class="ura-genui-tag" data-tone={step.tone ?? 'neutral'}>
                        {b()}
                      </span>
                    )}
                  </Show>
                </div>
                <Show when={step.description}>
                  {(desc) => <p class="ura-genui-step-desc m-0">{desc()}</p>}
                </Show>
              </div>
            </li>
          )}
        </For>
      </ol>
    </div>
  );
}
