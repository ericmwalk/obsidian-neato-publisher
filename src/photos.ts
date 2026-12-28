// Uploads photos that are only in the vault to the site's Media on Neato, and swaps
// their links into the note.

import { App, Notice, TFile } from "obsidian";
import { errorMessage } from "./errors";
import { NeatoApi } from "./neatoapi";
import { localImages, photoName, replaceLocalImages, splitNote } from "./notetext";
import { NeatoSettings } from "./types";

const TYPES: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp",
};
const MAX_BYTES = 40 * 1024 * 1024;

export interface FoundPhotos {
  ready: Map<string, TFile>; // by the way the note writes them
  problems: string[]; // the rest, with why
}

export class PhotoUploader {
  constructor(private app: App, private settings: NeatoSettings, private api: NeatoApi) {}

  find(body: string, note: TFile): FoundPhotos {
    const found: FoundPhotos = { ready: new Map(), problems: [] };
    for (const target of new Set(localImages(body))) {
      const name = photoName(target);
      const file = this.app.metadataCache.getFirstLinkpathDest(name, note.path);
      if (!file) found.problems.push(`${name}: not found in your vault`);
      else if (/^hei[cf]$/i.test(file.extension)) found.problems.push(`${name}: Neato doesn't take HEIC photos. Save it as a JPEG first`);
      else if (!TYPES[file.extension.toLowerCase()]) found.problems.push(`${name}: not a photo Neato takes (JPEG, PNG, GIF or WebP)`);
      else if (file.stat.size > MAX_BYTES) found.problems.push(`${name}: over Neato's 40 MB limit`);
      else found.ready.set(target, file);
    }
    return found;
  }

  /** Uploads the photos and swaps their links into the note. Throws if any of them fails. */
  async upload(note: TFile, photos: Map<string, TFile>) {
    const site = this.settings.site;
    const progress = new Notice("Uploading photos to Neato…", 0);
    const done = new Map<TFile, string>(); // a photo used twice goes up once
    let deleted = 0;
    let failed: string | null = null;
    try {
      let n = 0;
      for (const [target, file] of photos) {
        progress.setMessage(`Uploading ${++n} of ${photos.size}: ${file.name}…`);
        let url = done.get(file);
        if (!url) {
          url = await this.api.uploadPhoto(site, file.name, TYPES[file.extension.toLowerCase()], await this.app.vault.readBinary(file));
          done.set(file, url);
        }
        // Swapped in one by one, so a photo that's up stays up if a later one fails.
        const link = url;
        await this.app.vault.process(note, (content) => {
          const { body } = splitNote(content);
          const start = body ? content.lastIndexOf(body) : content.length;
          return content.slice(0, start) + replaceLocalImages(body, target, link) + content.slice(start + body.length);
        });
      }
    } catch (error) {
      failed = errorMessage(error);
    } finally {
      progress.hide();
    }

    if (this.settings.deletePhotos) {
      const { body } = splitNote(await this.app.vault.read(note));
      const stillHere = new Set(this.find(body, note).ready.values());
      for (const file of done.keys()) {
        if (stillHere.has(file) || this.usedElsewhere(file, note)) continue;
        await this.app.fileManager.trashFile(file);
        deleted++;
      }
    }
    if (done.size > 0) {
      const kept = this.settings.deletePhotos ? done.size - deleted : 0;
      new Notice(
        `🖼️ Uploaded ${done.size} photo${done.size === 1 ? "" : "s"}` +
        (deleted > 0 ? `, deleted ${deleted} from your vault` : "") +
        (kept > 0 ? `, kept ${kept} that other notes use` : "") + "."
      );
    }
    if (failed) throw new Error(`a photo didn't upload (${failed})`);
  }

  private usedElsewhere(photo: TFile, note: TFile): boolean {
    return Object.entries(this.app.metadataCache.resolvedLinks).some(
      ([path, links]) => path !== note.path && photo.path in links
    );
  }
}
