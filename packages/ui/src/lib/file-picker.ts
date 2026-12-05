import { open } from '@tauri-apps/plugin-dialog';

export type FilePickerFn = (title: string, filterLabel: string) => Promise<string | null>;
export type DirectoryPickerFn = (title: string) => Promise<string | null>;

export interface NativeOpenOptions {
  directory: boolean;
  multiple: false;
  title: string;
  filters?: { name: string; extensions: string[] }[];
}

export type NativeOpenFn = (options: NativeOpenOptions) => Promise<string | null>;

/** A fresh options object per call: the plugin freezes the object it receives. */
export function createFilePicker(openFn: NativeOpenFn = open): FilePickerFn {
  return async (title, filterLabel) => {
    const selected = await openFn({
      directory: false,
      multiple: false,
      title,
      filters: [{ name: filterLabel, extensions: ['json', 'jsonc'] }],
    });
    return selected || null;
  };
}

/** Native OS directory picker for importing or creating a project folder. */
export function createDirectoryPicker(openFn: NativeOpenFn = open): DirectoryPickerFn {
  return async (title) => {
    const selected = await openFn({
      directory: true,
      multiple: false,
      title,
    });
    return selected || null;
  };
}
