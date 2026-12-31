// Notes that hold a file for the site, like a script or stylesheet: neato_file is its address
// (js/header.js), and the first code block is what's in it. Neato serves it exactly as it is.
// The rest of the note stays in Obsidian.

import { App, Notice, TFile } from "obsidian";
import { ask } from "./modals";
import { NeatoApi, NeatoFile } from "./neatoapi";
import { firstBlock, parsePageRef, textFingerprint } from "./notetext";
import type { Note, Publisher } from "./publisher";
import { NeatoSettings } from "./types";
import { textValue } from "./values";

export function isSiteFile(fm: Record<string, unknown> | undefined): boolean {
  return textValue(fm?.neato_file).trim() !== "";
}

interface SiteFile {
  path: string;
  from: string | null; // the site it was last sent to
  code: string;
}

export class FilePublisher {
  constructor(private app: App, private settings: NeatoSettings, private api: NeatoApi, private publisher: Publisher) {}

  async publish(file: TFile, note: Note) {
    const { site } = this.settings;
    const mine = this.read(note);
    if (mine.from && mine.from !== site) {
      const go = await ask(this.app, "Different site", (el) => {
        el.createEl("p", { text: `This file is on ${mine.from}, but the plugin is set to ${site}. Send it to ${site}?` });
      }, [{ label: `Send to ${site}`, value: true, main: true }]);
      if (!go) return;
    }
    const theirs = await this.api.file(site, `content/${mine.path}`);
    if (theirs && this.conflicts(note, mine, theirs)) {
      const go = await ask(this.app, "Different on Neato", (el) => {
        el.createEl("p", { text: `${site} has a version of ${mine.path} that didn't come from this note. Sending this one replaces it.` });
      }, [{ label: "Replace Neato's", value: true, warning: true }]);
      if (!go) return;
    }

    const progress = new Notice("Sending the file to Neato…", 0);
    try {
      await this.save(file, mine, theirs);
      const result = await this.publisher.waitForPublish(site, await this.api.publishSite(site));
      new Notice(result === "success" ? `📄 ${mine.path} is on ${site}.` : this.publisher.publishProblem(result), result === "success" ? undefined : 12000);
    } finally {
      progress.hide();
    }
  }

  /** For Publish a folder: sends the file without publishing the site, or says why it wasn't sent. */
  async sendQuietly(file: TFile, note: Note): Promise<"created" | "updated" | "same" | { skipped: string }> {
    const { site } = this.settings;
    const mine = this.read(note);
    if (mine.from && mine.from !== site) return { skipped: `it's on ${mine.from}. Publish it by itself to send it to ${site}` };
    const theirs = await this.api.file(site, `content/${mine.path}`);
    if (theirs && this.conflicts(note, mine, theirs)) {
      return { skipped: `${mine.path} is different on Neato. Publish it by itself to replace it` };
    }
    const changed = await this.save(file, mine, theirs);
    return !theirs ? "created" : changed ? "updated" : "same";
  }

  /** Where the note's file goes, or null when neato_file isn't one. */
  whereIs(fm: Record<string, unknown> | undefined): { path: string; from: string | null } | null {
    const text = textValue(fm?.neato_file).trim().replace(/^\/+/, "");
    // js/header.js could be a site called js, so only the sites we know count.
    const ref = parsePageRef(text);
    const known = ref && (ref.site === this.settings.site || this.settings.sites.some((choice) => choice.site === ref.site));
    const path = ref && known ? ref.page : text;
    // Pages and templates have their own ways in, and a name that starts with a dot is never served.
    if (!/^([\w-][\w.-]*\/)*[\w-][\w.-]*\.[a-z0-9]+$/i.test(path) || /\.(md|php)$/i.test(path)) return null;
    return { path, from: ref && known ? ref.site : null };
  }

  private read(note: Note): SiteFile {
    const where = this.whereIs(note.fm);
    if (!where) throw new Error("neato_file is the file's address on your site, like js/header.js. Use letters, numbers and dashes.");
    const code = firstBlock(note.body);
    if (!code) throw new Error("put what goes in the file in a code block");
    return { ...where, code };
  }

  private conflicts(note: Note, mine: SiteFile, theirs: NeatoFile): boolean {
    const now = textFingerprint(theirs.content);
    return now !== textFingerprint(mine.code) && now !== (mine.from ? textValue(note.fm.neato_sync) : "");
  }

  private async save(file: TFile, mine: SiteFile, theirs: NeatoFile | null): Promise<boolean> {
    const { site } = this.settings;
    const sync = textFingerprint(mine.code);
    const changed = !theirs || textFingerprint(theirs.content) !== sync;
    if (changed) await this.api.saveFile(site, `content/${mine.path}`, `${mine.code}\n`, theirs?.hash);
    await this.publisher.updateNote(file, (fm) => {
      fm.neato_file = `${site}/${mine.path}`;
      fm.neato_sync = sync;
    });
    return changed;
  }
}
