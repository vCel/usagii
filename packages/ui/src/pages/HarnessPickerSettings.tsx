import type { JSX } from '@solidjs/web';
import { createMemo, For } from 'solid-js';
import { Badge, Button, Switch } from '../components/primitives';
import { usePrimitiveTranslate } from '../components/primitives/shared';
import type { SupportedLocale } from '../i18n/types';
import type { ChatSession } from '../lib/chat-session';
import { harnessTabs, orderHarnessTabs } from '../lib/model-catalog';
import type { ProviderSession } from '../lib/provider-session';
import { PropertyGroup, PropertyRow } from '../primitives/form';

interface HarnessPickerSettingsProps {
  readonly chat: ChatSession;
  readonly providers: ProviderSession;
  readonly locale?: SupportedLocale;
}

export function HarnessPickerSettings(props: HarnessPickerSettingsProps): JSX.Element {
  const t = usePrimitiveTranslate(() => props.locale);
  const tabs = createMemo(() => {
    const known = new Map(
      props.providers.harnesses().map(({ manifest }) => [
        manifest.harnessId,
        {
          harnessId: manifest.harnessId,
          displayName: manifest.displayName,
          availability: manifest.certification.state,
        },
      ]),
    );
    for (const harness of props.chat.harnesses()) known.set(harness.harnessId, harness);
    return harnessTabs([...known.values()]);
  });
  const state = () => props.chat.harnessPicker();
  const ordered = createMemo(() => orderHarnessTabs(tabs(), state().order));
  const name = (id: string) => tabs().find((tab) => tab.id === id)?.name ?? id;

  function move(id: string, direction: -1 | 1) {
    const order = ordered().map((tab) => tab.id);
    const index = order.indexOf(id);
    const neighbor = order[index + direction];
    if (index < 0 || neighbor === undefined) return;
    order[index + direction] = id;
    order[index] = neighbor;
    const extras = state().order.filter((saved) => !order.includes(saved));
    props.chat.setHarnessPicker({ ...state(), order: [...order, ...extras] });
  }

  function updateVisibility(id: string, shown: boolean) {
    const hidden = new Set(state().hidden);
    if (shown) hidden.delete(id);
    else hidden.add(id);
    props.chat.setHarnessPicker({ ...state(), hidden: [...hidden] });
  }

  return (
    <PropertyGroup label={t('providers.harnessPicker.heading')}>
      <p class="ura-harness-picker-hint">{t('providers.harnessPicker.hint')}</p>
      <ol class="ura-prop-list">
        <For each={ordered().map((tab) => tab.id)}>
          {(id, index) => {
            const available = () => tabs().find((tab) => tab.id === id)?.available;
            return (
              <PropertyRow
                as="li"
                label={
                  <span class="flex flex-wrap items-center gap-2">
                    {name(id)}
                    <Badge tone={available() ? 'success' : 'neutral'} locale={props.locale}>
                      {available()
                        ? t('providers.harnessPicker.available')
                        : t('chat.composer.harnessUnavailable')}
                    </Badge>
                  </span>
                }
              >
                <Switch
                  ariaLabel={t('providers.harnessPicker.show', { harness: name(id) })}
                  checked={!state().hidden.includes(id)}
                  onChange={(shown) => updateVisibility(id, shown)}
                />
                <Button
                  variant="ghost"
                  ariaLabel={t('providers.harnessPicker.moveUpLabel', { harness: name(id) })}
                  disabled={index() === 0}
                  onClick={() => move(id, -1)}
                >
                  {t('providers.harnessPicker.moveUp')}
                </Button>
                <Button
                  variant="ghost"
                  ariaLabel={t('providers.harnessPicker.moveDownLabel', { harness: name(id) })}
                  disabled={index() === ordered().length - 1}
                  onClick={() => move(id, 1)}
                >
                  {t('providers.harnessPicker.moveDown')}
                </Button>
              </PropertyRow>
            );
          }}
        </For>
      </ol>
    </PropertyGroup>
  );
}
