import type { MapFile } from '../world/mapFile';

// The map being worked on in the editor. It lives in the browser until it is saved as a file, and
// the game can play it straight from there (/?map=draft).

export const DRAFT_MAP_ID = 'draft';
const STORAGE_KEY = 'crownfall.editor.draft';

export interface MapDraft {
  file: MapFile;
  openedId: string | null; // The saved map it started from; null for a new one
  unsaved: boolean;
}

export function readDraft(): MapDraft | null {
  try {
    const draft = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as MapDraft | null;
    return draft?.file ? draft : null;
  } catch {
    return null;
  }
}

export function writeDraft(draft: MapDraft): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
}
