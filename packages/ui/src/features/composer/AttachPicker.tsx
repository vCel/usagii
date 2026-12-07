import { createEffect, createSignal, createUniqueId, For, type JSX, on, Show } from 'solid-js';
import { Input } from '../../components/primitives/Input';
import { SegmentedControl } from '../../components/primitives/SegmentedControl';
import { usePrimitiveTranslate } from '../../components/primitives/shared';
import { ActionRow } from '../../primitives/controls/ActionRow';
import { PillButton } from '../../primitives/controls/PillButton';
import { CirclePlus, File, GitPullRequest, Image } from '../../primitives/icon';
import { GlassPopover } from '../../primitives/overlay/GlassPopover';
import {
  MENTION_PREFIXES,
  type MentionCandidate,
  type MentionPrefix,
  type MentionProviderRegistry,
} from '../../registries/mentionRegistry';
import type {
  SlashCommandRegistration,
  SlashCommandRegistry,
} from '../../registries/slashCommandRegistry';
import { PREFIX_GROUP_KEY } from './ComposerTriggerPopover';

export type AttachPickerTab = MentionPrefix | 'media';

export interface AttachPickerProps {
  readonly registry: MentionProviderRegistry;
  readonly slashCommands: SlashCommandRegistry;
  readonly hasGitRepo: boolean;
  /** Inserts a mention pill at the caret. */
  readonly onPickMention: (candidate: MentionCandidate) => void;
  /** Runs or opens the `$ARGUMENTS` bar for a `/` command. */
  readonly onPickCommand: (entry: SlashCommandRegistration) => void;
  /** Image or screenshot drop / pick. */
  readonly onAttachImage: () => void;
  readonly onAttachFile: () => void | Promise<void>;
  readonly onAttachPr: () => void;
  /** Initial tab (tests / deep links). */
  readonly initialTab?: AttachPickerTab;
}

const TAB_ORDER: readonly AttachPickerTab[] = [...MENTION_PREFIXES, 'media'];

/**
 * @primitive AttachPicker (`⊕` attach parity, feature view)
 * @invariants
 * - One `⊕` toolbar pill opens an origin-blooming `<GlassPopover role="dialog" placement="up" />`
 *   with a `<SegmentedControl />` tab per trigger (`@` `/` `$` `#` `!`) plus a media tab
 *   (image/screenshot, local file, PR link), so everything typeable is also pickable.
 * - Rows come from the same `MentionProviderRegistry` / `SlashCommandRegistry` as the inline
 *   trigger popovers; scope rows (`!file:`) drill into their second step in place.
 * - Composed purely from primitives (`<PillButton />`, `<GlassPopover />`, `<SegmentedControl />`,
 *   `<Input />`, `<ActionRow />` `8px` rows); zero raw controls, chrome, glass or scrollbars.
 * @consumers `<Composer />` toolbar (replaces the legacy `+` attach menu), `packages/ui/test/composer-triggers.test.tsx`
 */
export function AttachPicker(props: AttachPickerProps): JSX.Element {
  const t = usePrimitiveTranslate();
  const [open, setOpen] = createSignal(false);
  const [tab, setTab] = createSignal<AttachPickerTab>(props.initialTab ?? '!');
  const [query, setQuery] = createSignal('');
  const [rows, setRows] = createSignal<readonly MentionCandidate[]>([]);
  const dialogId = createUniqueId();
  let anchor: HTMLElement | undefined;
  let seq = 0;

  const close = (): void => {
    setOpen(false);
    setQuery('');
  };

  createEffect(
    on([open, tab, query], ([isOpen, currentTab, q]) => {
      const mine = ++seq;
      // Rows of the previous tab/query are dropped at once: they must never be selectable (a file
      // row inserted from the thread tab) while this search is pending.
      setRows([]);
      if (!isOpen || currentTab === 'media' || currentTab === '/') return;
      void props.registry
        .search(currentTab, q)
        .then((list) => {
          if (mine === seq) setRows(list);
        })
        .catch(() => {
          if (mine === seq) setRows([]);
        });
    }),
  );

  const commandRows = (): readonly SlashCommandRegistration[] =>
    (props.slashCommands.match(`/${query()}`) ?? []).map((m) => m.entry);

  const pick = (candidate: MentionCandidate): void => {
    if (candidate.disabled) return;
    if (candidate.scope) {
      // Second step of the two-step picker: `!file:` → list files.
      setQuery(candidate.ref.slice(1));
      return;
    }
    props.onPickMention(candidate);
    close();
  };

  const tabLabel = (value: AttachPickerTab): JSX.Element =>
    value === 'media' ? <Image class="w-4 h-4" aria-label={t('composer.attach.media')} /> : value;

  return (
    <div class="inline-flex" ref={(el) => (anchor = el)} data-attach-picker="true">
      <PillButton
        variant="secondary"
        size="sm"
        iconOnly
        ariaLabel={t('composer.attach.label')}
        title={t('composer.attach.label')}
        ariaHasPopup="dialog"
        ariaExpanded={open()}
        ariaControls={open() ? dialogId : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <CirclePlus class="w-4 h-4" aria-hidden="true" />
      </PillButton>
      <GlassPopover
        id={dialogId}
        open={open()}
        onClose={close}
        role="dialog"
        ariaLabel={t('composer.attach.label')}
        placement="up"
        align="start"
        originBloom
        shadow
        width="lg"
        anchorEl={() => anchor}
      >
        <div class="ura-cmp-attach-picker" data-attach-tab={tab()}>
          <SegmentedControl<AttachPickerTab>
            ariaLabel={t('composer.attach.tabs')}
            compact
            options={TAB_ORDER.map((value) => ({ value, label: tabLabel(value) }))}
            value={tab()}
            onChange={(value) => {
              setTab(value);
              setQuery('');
            }}
          />
          <Show
            when={tab() !== 'media'}
            fallback={
              <div class="flex flex-col gap-1">
                <ActionRow
                  ariaLabel={t('composer.attach.image')}
                  onClick={() => {
                    props.onAttachImage();
                    close();
                  }}
                >
                  <Image class="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{t('composer.attach.image')}</span>
                </ActionRow>
                <ActionRow
                  ariaLabel={t('composer.attach.file')}
                  onClick={() => {
                    void props.onAttachFile();
                    close();
                  }}
                >
                  <File class="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{t('composer.attach.file')}</span>
                </ActionRow>
                <Show when={props.hasGitRepo}>
                  <ActionRow
                    ariaLabel={t('composer.attach.pr')}
                    onClick={() => {
                      props.onAttachPr();
                      close();
                    }}
                  >
                    <GitPullRequest class="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{t('composer.attach.pr')}</span>
                  </ActionRow>
                </Show>
              </div>
            }
          >
            <Input
              label={t(PREFIX_GROUP_KEY[tab() as MentionPrefix])}
              value={query()}
              placeholder={t('composer.attach.search')}
              type="search"
              autocomplete="off"
              spellcheck={false}
              onInput={setQuery}
            />
            <div class="ura-cmp-trigger-list flex flex-col gap-1" data-attach-rows="true">
              <Show
                when={tab() === '/'}
                fallback={
                  <For
                    each={rows()}
                    fallback={<p class="ura-cmp-trigger-empty">{t('composer.trigger.empty')}</p>}
                  >
                    {(row) => (
                      <ActionRow
                        variant="compact"
                        disabled={row.disabled === true}
                        ariaLabel={row.ref}
                        title={row.detail}
                        onClick={() => pick(row)}
                      >
                        <span class="ura-slash-command">{row.ref}</span>
                        <span class="ura-slash-description">
                          {row.disabled ? t('composer.trigger.unavailable') : (row.detail ?? '')}
                        </span>
                      </ActionRow>
                    )}
                  </For>
                }
              >
                <For
                  each={commandRows()}
                  fallback={<p class="ura-cmp-trigger-empty">{t('composer.trigger.empty')}</p>}
                >
                  {(entry) => (
                    <ActionRow
                      variant="compact"
                      disabled={entry.disabled === true}
                      ariaLabel={`/${entry.command}`}
                      onClick={() => {
                        props.onPickCommand(entry);
                        close();
                      }}
                    >
                      <span class="ura-slash-command">/{entry.command}</span>
                      <span class="ura-slash-description">{entry.description?.() ?? ''}</span>
                    </ActionRow>
                  )}
                </For>
              </Show>
            </div>
          </Show>
        </div>
      </GlassPopover>
    </div>
  );
}
