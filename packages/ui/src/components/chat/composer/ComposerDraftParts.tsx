import { createSignal, For, type JSX, Show } from 'solid-js';
import { formatTokenBadge } from '../../../features/composer/trigger-controller';
import {
  type DraftPosition,
  insertTextAt,
  type OrderedDraftState,
  removePart,
  setTextPart,
} from '../../../lib/ordered-draft';
import { Trash2 } from '../../../primitives/icon';
import { Badge } from '../../primitives';
import { FloatingScrollbar } from '../../primitives/FloatingScrollbar';
import { usePrimitiveTranslate } from '../../primitives/shared';

export function ComposerTextarea(
  props: JSX.TextareaHTMLAttributes<HTMLTextAreaElement>,
): JSX.Element {
  let input: HTMLTextAreaElement | undefined;
  return (
    <div class="ura-scrollbar-frame">
      <textarea
        {...props}
        ref={input}
        class="ura-chat-textarea ura-autogrow ura-scrollbar-viewport"
      />
      <FloatingScrollbar viewport={() => input} watch={() => props.value} />
    </div>
  );
}

export interface ComposerDraftPartsProps {
  readonly draft: OrderedDraftState;
  readonly isMultiPart: boolean;
  readonly singleText: { readonly id: string; readonly text: string } | null;
  readonly onUpdateDraft: (updater: (prev: OrderedDraftState) => OrderedDraftState) => void;
  readonly onActivePosChange: (pos: DraftPosition) => void;
  readonly onPaste: (ev: ClipboardEvent, pos: DraftPosition) => void;
  readonly onKeyDown: (ev: KeyboardEvent) => void;
  /** `Backspace` at the start of the segment after a mention pill (or on the pill) unwraps it. */
  readonly onUnwrapMention?: (partId: string) => void;
  /** Combobox wiring for the `/` command menu and trigger popovers. */
  readonly commandMenu?: {
    readonly open: boolean;
    readonly listboxId: string;
    readonly activeOptionId?: string;
  };
}

/** Single-textarea or multi-part interleaved draft editor (text segments, images, forge refs). */
export function ComposerDraftParts(props: ComposerDraftPartsProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [gapDrafts, setGapDrafts] = createSignal<Record<string, string>>({});

  return (
    <Show
      when={props.isMultiPart}
      fallback={
        <ComposerTextarea
          id="chat-composer-input"
          aria-label={
            props.singleText
              ? t('chat.composer.segmentLabel', { index: 1 })
              : t('chat.composer.label')
          }
          placeholder={t('chat.composer.placeholder')}
          rows={2}
          // Combobox semantics only while the `/` menu is open; otherwise a plain textbox.
          role={props.commandMenu?.open ? 'combobox' : undefined}
          aria-autocomplete={props.commandMenu?.open ? 'list' : undefined}
          aria-expanded={props.commandMenu?.open ? true : undefined}
          aria-controls={props.commandMenu?.open ? props.commandMenu.listboxId : undefined}
          aria-activedescendant={
            props.commandMenu?.open ? props.commandMenu.activeOptionId : undefined
          }
          value={props.singleText?.text ?? ''}
          data-draft-text-part={props.singleText?.id}
          onKeyUp={(ev) =>
            props.onActivePosChange({
              partIndex: 0,
              offset: ev.currentTarget.selectionStart ?? ev.currentTarget.value.length,
            })
          }
          onFocus={(ev) =>
            props.onActivePosChange({
              partIndex: 0,
              offset: ev.currentTarget.selectionStart ?? ev.currentTarget.value.length,
            })
          }
          onClick={(ev) =>
            props.onActivePosChange({
              partIndex: 0,
              offset: ev.currentTarget.selectionStart ?? ev.currentTarget.value.length,
            })
          }
          onInput={(ev) => {
            const val = ev.currentTarget.value;
            const caret = ev.currentTarget.selectionStart ?? val.length;
            props.onActivePosChange({ partIndex: 0, offset: caret });
            props.onUpdateDraft((prev) => {
              const first = prev.parts[0];
              if (prev.parts.length === 1 && first && first.kind === 'text') {
                return setTextPart(prev, first.id, val);
              }
              return insertTextAt(prev, val, { partIndex: 0, offset: 0 });
            });
          }}
          onPaste={(ev) =>
            props.onPaste(ev, {
              partIndex: 0,
              offset: ev.currentTarget.selectionStart ?? ev.currentTarget.value.length,
            })
          }
          onKeyDown={props.onKeyDown}
        />
      }
    >
      <div class="ura-chat-draft-parts flex flex-col gap-2">
        <For each={props.draft.parts}>
          {(part, idx) => {
            const isLast = () => idx() === props.draft.parts.length - 1;
            const nextIsNonText = () => {
              const next = props.draft.parts[idx() + 1];
              return next !== undefined && next.kind !== 'text';
            };
            const needsGapAfter = () => part.kind !== 'text' && (isLast() || nextIsNonText());
            const gapKey = () => `gap-${part.id}`;

            return (
              <>
                <Show when={part.kind === 'text'}>
                  <ComposerTextarea
                    aria-label={t('chat.composer.segmentLabel', { index: idx() + 1 })}
                    rows={2}
                    value={part.kind === 'text' ? part.text : ''}
                    data-draft-text-part={part.id}
                    role={props.commandMenu?.open ? 'combobox' : undefined}
                    aria-expanded={props.commandMenu?.open ? true : undefined}
                    aria-controls={
                      props.commandMenu?.open ? props.commandMenu.listboxId : undefined
                    }
                    aria-activedescendant={
                      props.commandMenu?.open ? props.commandMenu.activeOptionId : undefined
                    }
                    onKeyUp={(ev) =>
                      props.onActivePosChange({
                        partIndex: idx(),
                        offset: ev.currentTarget.selectionStart ?? ev.currentTarget.value.length,
                      })
                    }
                    onFocus={(ev) =>
                      props.onActivePosChange({
                        partIndex: idx(),
                        offset: ev.currentTarget.selectionStart ?? ev.currentTarget.value.length,
                      })
                    }
                    onClick={(ev) =>
                      props.onActivePosChange({
                        partIndex: idx(),
                        offset: ev.currentTarget.selectionStart ?? ev.currentTarget.value.length,
                      })
                    }
                    onInput={(ev) => {
                      const val = ev.currentTarget.value;
                      const caret = ev.currentTarget.selectionStart ?? val.length;
                      props.onActivePosChange({ partIndex: idx(), offset: caret });
                      props.onUpdateDraft((prev) => setTextPart(prev, part.id, val));
                    }}
                    onPaste={(ev) =>
                      props.onPaste(ev, {
                        partIndex: idx(),
                        offset: ev.currentTarget.selectionStart ?? ev.currentTarget.value.length,
                      })
                    }
                    onKeyDown={(ev) => {
                      const prev = props.draft.parts[idx() - 1];
                      if (
                        ev.key === 'Backspace' &&
                        prev?.kind === 'mention' &&
                        ev.currentTarget.selectionStart === 0 &&
                        ev.currentTarget.selectionEnd === 0 &&
                        props.onUnwrapMention
                      ) {
                        // Atomic pill: Backspace first unwraps it back to raw text.
                        ev.preventDefault();
                        props.onUnwrapMention(prev.id);
                        return;
                      }
                      props.onKeyDown(ev);
                    }}
                  />
                </Show>

                <Show when={part.kind === 'mention' ? part : null}>
                  {(mention) => (
                    <span
                      data-draft-part={mention().id}
                      data-mention-pill={mention().ref}
                      data-warning={(mention().secretWarnings ?? 0) > 0 ? 'true' : undefined}
                      class="ura-cmp-mention-pill"
                    >
                      {/* Native unwrap control: click, Enter and Space unwrap; Backspace/Delete too. */}
                      <button
                        type="button"
                        class="ura-cmp-mention-unwrap"
                        title={
                          (mention().secretWarnings ?? 0) > 0
                            ? t('composer.pill.secretsMasked', {
                                count: mention().secretWarnings ?? 0,
                              })
                            : t('composer.pill.unwrapHint', { ref: mention().ref })
                        }
                        aria-label={t('composer.pill.unwrapHint', { ref: mention().ref })}
                        onClick={() => props.onUnwrapMention?.(mention().id)}
                        onKeyDown={(ev) => {
                          if (ev.key === 'Backspace' || ev.key === 'Delete') {
                            ev.preventDefault();
                            props.onUnwrapMention?.(mention().id);
                          }
                        }}
                      >
                        <span>{mention().ref}</span>
                        <Show when={(mention().tokenCount ?? 0) > 0}>
                          <span class="ura-cmp-token-badge">
                            {`· ${t('composer.trigger.tokens', {
                              count: formatTokenBadge(mention().tokenCount ?? 0),
                            })}`}
                          </span>
                        </Show>
                      </button>
                      <button
                        type="button"
                        aria-label={t('composer.pill.remove', { label: mention().label })}
                        onClick={() =>
                          props.onUpdateDraft((prev) => removePart(prev, mention().id))
                        }
                        class="inline-flex items-center justify-center rounded-pill p-1 border-0 bg-transparent hover:bg-element-fill-hover text-current cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
                      >
                        <Trash2 class="stroke-icon w-3 h-3 shrink-0" aria-hidden="true" />
                      </button>
                    </span>
                  )}
                </Show>

                <Show when={part.kind === 'image'}>
                  <div
                    data-draft-part={part.id}
                    data-part-status={part.kind === 'image' ? part.status : ''}
                    class="inline-flex items-center gap-2 rounded-pill border border-solid border-border-subtle bg-element-fill-rest px-3 py-1 text-caption text-fg-primary w-fit"
                  >
                    <span>{part.kind === 'image' ? part.label : ''}</span>
                    <Show when={part.kind === 'image' && part.status === 'pending'}>
                      <Badge tone="info">{t('chat.composer.partDecoding')}</Badge>
                    </Show>
                    <Show when={part.kind === 'image' && part.status === 'error'}>
                      <Badge tone="error">
                        {t('chat.composer.partFailed', {
                          code: part.kind === 'image' ? (part.errorCode ?? 'error') : 'error',
                        })}
                      </Badge>
                    </Show>
                    <button
                      type="button"
                      aria-label={t('chat.composer.removePart', {
                        label: part.kind === 'image' ? part.label : '',
                      })}
                      onClick={() => props.onUpdateDraft((prev) => removePart(prev, part.id))}
                      class="inline-flex items-center justify-center rounded-pill p-1 border-0 bg-transparent hover:bg-element-fill-hover text-fg-secondary cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
                    >
                      <Trash2 class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                    </button>
                  </div>
                </Show>

                <Show when={part.kind === 'forge_ref'}>
                  <div
                    data-draft-part={part.id}
                    class="inline-flex items-center gap-2 rounded-pill border border-solid border-border-subtle bg-element-fill-rest px-3 py-1 text-caption text-fg-primary w-fit"
                  >
                    <span>{part.kind === 'forge_ref' ? `${part.refId}: ${part.label}` : ''}</span>
                    <button
                      type="button"
                      aria-label={t('chat.composer.removePart', {
                        label: part.kind === 'forge_ref' ? part.label : '',
                      })}
                      onClick={() => props.onUpdateDraft((prev) => removePart(prev, part.id))}
                      class="inline-flex items-center justify-center rounded-pill p-1 border-0 bg-transparent hover:bg-element-fill-hover text-fg-secondary cursor-pointer focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
                    >
                      <Trash2 class="stroke-icon w-4 h-4 shrink-0" aria-hidden="true" />
                    </button>
                  </div>
                </Show>

                <Show when={needsGapAfter()}>
                  <input
                    type="text"
                    aria-label={t('chat.composer.segmentLabel', { index: idx() + 2 })}
                    placeholder={t('chat.composer.placeholder')}
                    value={gapDrafts()[gapKey()] ?? ''}
                    onFocus={() => props.onActivePosChange({ partIndex: idx() + 1, offset: 0 })}
                    onInput={(ev) => {
                      const text = ev.currentTarget.value;
                      if (!text) return;
                      setGapDrafts((prev) => ({ ...prev, [gapKey()]: '' }));
                      props.onUpdateDraft((prev) =>
                        insertTextAt(prev, text, { partIndex: idx() + 1, offset: 0 }),
                      );
                    }}
                    onPaste={(ev) => props.onPaste(ev, { partIndex: idx() + 1, offset: 0 })}
                    onKeyDown={props.onKeyDown}
                    class="w-full bg-transparent text-body text-fg-primary font-ui border border-solid border-border-subtle rounded-field px-2 py-1 focus-visible:outline-solid focus-visible:outline-focus-width focus-visible:outline-focus-offset focus-visible:outline-safety-focus-ring"
                  />
                </Show>
              </>
            );
          }}
        </For>
      </div>
    </Show>
  );
}
