import { describe, expect, test } from 'bun:test';

const FILE_PICKER_MODULE_PATH = '../src/lib/file-picker';

const PICKER_TITLE = 'Choose a theme file';
const PICKER_FILTER_LABEL = 'Theme files';
const THEME_EXTENSIONS = ['json', 'jsonc'];

interface NativeOpenFilter {
  name: string;
  extensions: string[];
}

interface NativeOpenOptions {
  directory: boolean;
  multiple: boolean;
  title: string;
  filters: NativeOpenFilter[];
}

type NativeOpenFn = (options: NativeOpenOptions) => Promise<string | null>;
type FilePickerFn = (title: string, filterLabel: string) => Promise<string | null>;

interface FilePickerModule {
  createFilePicker: (openFn: NativeOpenFn) => FilePickerFn;
}

async function loadFilePickerModule(): Promise<FilePickerModule> {
  return (await import(FILE_PICKER_MODULE_PATH)) as FilePickerModule;
}

function recordingOpen(result: string | null): {
  calls: NativeOpenOptions[];
  openFn: NativeOpenFn;
} {
  const calls: NativeOpenOptions[] = [];
  const openFn: NativeOpenFn = async (options) => {
    calls.push(options);
    return result;
  };
  return { calls, openFn };
}

describe('createFilePicker', () => {
  test('opens one single-file, non-directory dialog with json/jsonc filter and supplied labels', async () => {
    const { createFilePicker } = await loadFilePickerModule();
    const { calls, openFn } = recordingOpen(null);

    await createFilePicker(openFn)(PICKER_TITLE, PICKER_FILTER_LABEL);

    expect(calls).toHaveLength(1);
    const [options] = calls;
    expect(options?.directory).toBe(false);
    expect(options?.multiple).toBe(false);
    expect(options?.title).toBe(PICKER_TITLE);
    expect(options?.filters).toHaveLength(1);
    expect(options?.filters[0]?.name).toBe(PICKER_FILTER_LABEL);
    expect(options?.filters[0]?.extensions).toEqual(THEME_EXTENSIONS);
  });

  test('returns the chosen path string unchanged', async () => {
    const { createFilePicker } = await loadFilePickerModule();
    const chosenPath = 'C:\\themes\\my theme.jsonc';
    const { openFn } = recordingOpen(chosenPath);

    const result = await createFilePicker(openFn)(PICKER_TITLE, PICKER_FILTER_LABEL);

    expect(result).toBe(chosenPath);
  });

  test('returns null when the user cancels the native dialog', async () => {
    const { createFilePicker } = await loadFilePickerModule();
    const { openFn } = recordingOpen(null);

    const result = await createFilePicker(openFn)(PICKER_TITLE, PICKER_FILTER_LABEL);

    expect(result).toBeNull();
  });

  test('propagates a native rejection as a failure, never as a selection', async () => {
    const { createFilePicker } = await loadFilePickerModule();
    const nativeError = new Error('native dialog unavailable');
    const openFn: NativeOpenFn = async () => {
      throw nativeError;
    };

    let outcome: string | null | undefined;
    let failure: unknown;
    try {
      outcome = await createFilePicker(openFn)(PICKER_TITLE, PICKER_FILTER_LABEL);
    } catch (error) {
      failure = error;
    }

    expect(failure).toBe(nativeError);
    expect(outcome).toBeUndefined();
  });
});
