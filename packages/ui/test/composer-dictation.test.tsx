import { expect, mock, test } from 'bun:test';
import { fireEvent, render } from '@solidjs/testing-library';
import { MicButton } from '../src/components/chat/composer/MicButton';
import { useDictation } from '../src/components/chat/composer/useDictation';

test('unsupported speech recognition hides the mic and its controls are safe no-ops', () => {
  const onText = mock(() => {});
  const ui = render(() => {
    const dictation = useDictation(onText);
    expect(dictation.supported).toBe(false);
    dictation.start();
    dictation.stop();
    dictation.toggle();
    expect(dictation.listening()).toBe(false);
    return <MicButton dictation={dictation} />;
  });
  expect(ui.queryByRole('button')).toBeNull();
  expect(onText).not.toHaveBeenCalled();
});

test('webkit recognition only commits final transcripts and stops on request', () => {
  class SpeechRecognitionStub {
    static current: SpeechRecognitionStub;
    onresult?: (event: { resultIndex: number; results: unknown[] }) => void;
    onend?: () => void;
    start() {
      SpeechRecognitionStub.current = this;
    }
    stop() {
      this.onend?.();
    }
  }

  Object.defineProperty(window, 'webkitSpeechRecognition', {
    configurable: true,
    value: SpeechRecognitionStub,
  });
  try {
    const onText = mock(() => {});
    const ui = render(() => {
      const dictation = useDictation(onText);
      return <MicButton dictation={dictation} />;
    });
    const mic = ui.getByRole('button', { name: 'Dictation' });
    fireEvent.click(mic);
    expect(mic.getAttribute('aria-pressed')).toBe('true');
    SpeechRecognitionStub.current.onresult?.({
      resultIndex: 0,
      results: [
        { isFinal: false, 0: { transcript: 'interim draft' } },
        { isFinal: true, 0: { transcript: 'confirmed text' } },
      ],
    });
    expect(onText).toHaveBeenCalledTimes(1);
    expect(onText).toHaveBeenCalledWith('confirmed text');
    fireEvent.click(mic);
    expect(mic.getAttribute('aria-pressed')).toBe('false');
  } finally {
    Reflect.deleteProperty(window, 'webkitSpeechRecognition');
  }
});
