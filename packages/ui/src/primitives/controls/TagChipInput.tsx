import type { JSX } from '@solidjs/web';
import { createSignal, createUniqueId, For, Show } from 'solid-js';
import { cn } from '../../lib/cn';
import { X } from '../icon';
import { createFlipList } from '../motion';

/** Props for {@link TagChipInput}. */
export interface TagChipInputProps {
  readonly label?: JSX.Element;
  readonly ariaLabel?: string;
  readonly tags: readonly string[];
  readonly placeholder?: string;
  readonly maxTags?: number;
  readonly disabled?: boolean;
  readonly error?: string;
  readonly removeTagLabel?: (tag: string) => string;
  readonly class?: string;
  readonly onChange: (nextTags: readonly string[]) => void;
}

/**
 * @primitive TagChipInput
 * @invariants
 * - Recessed `rounded-control` (`12px`) container housing `9999px` pill tag chips (`rounded-pill`) and an inline text input.
 * - Commits trimmed, deduplicated tags on `Enter` or `,`, removes the last tag on `Backspace` when input is empty, and exposes per-chip dismiss buttons.
 * - Domain-free: accepts plain string arrays with `cn()` class merging and `--ura-*` tokens only.
 * @consumers Agent skill/tool allowlists, model alias editors, filter bars, automation trigger tags
 */
export function TagChipInput(props: TagChipInputProps): JSX.Element {
  const flipRef = createFlipList();
  const inputId = createUniqueId();
  const errorId = `${inputId}-error`;
  const [draft, setDraft] = createSignal('');
  let inputEl: HTMLInputElement | undefined;

  const atLimit = (): boolean => props.maxTags !== undefined && props.tags.length >= props.maxTags;

  const commitDraft = (raw: string): void => {
    if (props.disabled || atLimit()) return;
    const parts = raw
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);
    if (parts.length === 0) return;
    const next = [...props.tags];
    for (const part of parts) {
      if (props.maxTags !== undefined && next.length >= props.maxTags) break;
      if (!next.includes(part)) next.push(part);
    }
    if (next.length !== props.tags.length) {
      props.onChange(next);
    }
    setDraft('');
  };

  const removeTag = (tag: string): void => {
    if (props.disabled) return;
    props.onChange(props.tags.filter((item) => item !== tag));
  };

  const handleKeyDown: JSX.EventHandler<HTMLInputElement, KeyboardEvent> = (event) => {
    if (props.disabled) return;
    if (event.key === 'Enter' || event.key === ',') {
      if (draft().trim().length > 0) {
        event.preventDefault();
        commitDraft(draft());
      } else if (event.key === ',') {
        event.preventDefault();
      }
      return;
    }
    if (event.key === 'Backspace' && draft().length === 0 && props.tags.length > 0) {
      event.preventDefault();
      props.onChange(props.tags.slice(0, -1));
    }
  };

  const hasError = (): boolean => Boolean(props.error && props.error.length > 0);

  return (
    <div data-tag-chip-input="true" class={cn('flex flex-col gap-1.5 w-full', props.class)}>
      <Show when={props.label !== undefined}>
        <label for={inputId} class="text-caption font-label text-fg-secondary leading-none">
          {props.label}
        </label>
      </Show>
      <div
        ref={flipRef}
        class={cn(
          'ura-tag-chip-field relative flex flex-wrap items-center gap-1.5 min-h-control-height px-2.5 py-1.5 rounded-control border border-solid bg-bg-canvas text-body font-ui',
          hasError() ? 'border-safety-error-border' : 'border-border-subtle',
          props.disabled && 'opacity-50 cursor-not-allowed',
        )}
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) {
            event.preventDefault();
            inputEl?.focus();
          }
        }}
      >
        <For each={props.tags}>
          {(tag) => (
            <span
              data-flip-item
              data-tag-chip={tag}
              class="inline-flex items-center gap-1 pl-2.5 pr-1.5 py-1 rounded-pill border-0 bg-element-fill-hover text-caption font-label leading-none text-fg-primary"
            >
              <span class="truncate max-w-sidebar">{tag}</span>
              <button
                type="button"
                disabled={props.disabled}
                aria-label={props.removeTagLabel ? props.removeTagLabel(tag) : `Remove ${tag}`}
                onClick={(event) => {
                  event.stopPropagation();
                  removeTag(tag);
                }}
                class="w-4 h-4 p-0 inline-flex items-center justify-center rounded-pill border-0 bg-transparent text-fg-muted hover:text-fg-primary hover:bg-element-fill-selected cursor-pointer disabled:cursor-not-allowed focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-safety-focus-ring transition-colors duration-fast"
              >
                <X class="w-3 h-3 stroke-icon shrink-0" aria-hidden="true" />
              </button>
            </span>
          )}
        </For>
        <input
          data-flip-item
          ref={inputEl}
          id={inputId}
          type="text"
          value={draft()}
          disabled={props.disabled || atLimit()}
          aria-label={props.ariaLabel}
          aria-invalid={hasError() ? 'true' : undefined}
          aria-describedby={hasError() ? errorId : undefined}
          placeholder={props.tags.length === 0 ? (props.placeholder ?? 'Add tag...') : ''}
          onInput={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={handleKeyDown}
          onBlur={() => commitDraft(draft())}
          class="flex-1 min-w-control-height border-0 bg-transparent text-body font-ui text-fg-primary placeholder:text-fg-muted outline-none disabled:cursor-not-allowed"
        />
      </div>
      <Show when={hasError()}>
        <span id={errorId} role="alert" class="text-caption text-safety-error-fg leading-none">
          {props.error}
        </span>
      </Show>
    </div>
  );
}
