import type { JSX } from '@solidjs/web';
import { Show } from 'solid-js';
import { Mic } from '../../../primitives/icon';
import { usePrimitiveTranslate } from '../../primitives/shared';
import type { Dictation } from './useDictation';

export interface MicButtonProps {
  dictation: Dictation;
}

export function MicButton(props: MicButtonProps): JSX.Element {
  const t = usePrimitiveTranslate();
  return (
    <Show when={props.dictation.supported}>
      <button
        type="button"
        class="ura-cmp-pill ura-cmp-mic"
        aria-label={t('chat.composer.mic.label')}
        aria-pressed={props.dictation.listening() ? 'true' : 'false'}
        title={t(
          props.dictation.listening() ? 'chat.composer.mic.stop' : 'chat.composer.mic.start',
        )}
        onClick={() => props.dictation.toggle()}
      >
        <Mic aria-hidden="true" class="ura-cmp-trigger-icon" />
      </button>
    </Show>
  );
}
