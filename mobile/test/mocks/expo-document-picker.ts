/**
 * Stand-in for `expo-document-picker` that keeps the real contract.
 *
 * The system picker cannot open on a test machine, so the test says what
 * the picker would have returned (see `expo-document-picker.controller.ts`).
 * The options the app asks for are recorded, so a test can check that the
 * file is copied into the cache — without that copy the file system may
 * not be able to read the picked URI straight away.
 */
import { __documentPickerController } from './expo-document-picker.controller';

export async function getDocumentAsync(
  options?: Record<string, unknown>,
): Promise<any> {
  __documentPickerController.calls.push(options ?? {});

  if (__documentPickerController.error) {
    throw __documentPickerController.error;
  }

  const result = __documentPickerController.result;
  if (!result) {
    // Nothing was filed for this pick: the user closed the picker.
    return { canceled: true, assets: null };
  }

  return result;
}

/** The types the picker exports, kept so an import does not break. */
export type DocumentPickerOptions = Record<string, unknown>;
export type DocumentPickerAsset = {
  uri: string;
  name?: string;
  mimeType?: string;
  size?: number;
};
export type DocumentPickerResult = {
  canceled: boolean;
  assets: DocumentPickerAsset[] | null;
};
