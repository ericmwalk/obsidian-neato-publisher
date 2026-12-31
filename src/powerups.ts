// Notes that hold a Power-Up: neato_power_up is its folder name, and the first ```yaml
// and ```php blocks are its two files. The rest of the note stays in Obsidian.

import { App, Notice, TFile } from "obsidian";
import { ask } from "./modals";
import { NeatoApi, NeatoError, NeatoFile } from "./neatoapi";
import { fencedBlock, parsePageRef, textFingerprint } from "./notetext";
import type { Note, Publisher } from "./publisher";
import { NeatoSettings } from "./types";
import { textValue } from "./values";

export function isPowerUp(fm: Record<string, unknown> | undefined): boolean {
  return textValue(fm?.neato_power_up).trim() !== "";
}

interface Part {
  path: string;
  code: string;
  before: NeatoFile | null;
}

export class PowerUpPublisher {
  constructor(private app: App, private settings: NeatoSettings, private api: NeatoApi, private publisher: Publisher) {}

  async publish(file: TFile, note: Note) {
    const { site } = this.settings;
    const text = textValue(note.fm.neato_power_up).trim();
    const ref = parsePageRef(text);
    const name = ref ? ref.page : text;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
      new Notice("neato_power_up is the Power-Up's folder name: small letters, numbers and dashes, like my-power-up.", 10000);
      return;
    }
    const php = fencedBlock(note.body, "php");
    const yaml = fencedBlock(note.body, "yaml");
    if (!php?.startsWith("<?php") || !yaml) {
      new Notice("A Power-Up needs two code blocks: ```yaml for power-up.yaml, and ```php that starts with <?php.", 10000);
      return;
    }

    const folder = `power-ups/${name}`;
    const parts: Part[] = [];
    for (const [path, code] of [[`${folder}/${name}.php`, php], [`${folder}/power-up.yaml`, yaml]]) {
      parts.push({ path, code, before: await this.api.file(site, path) });
    }
    const theirs = mark(parts.map((part) => part.before?.content ?? ""));
    const mine = mark(parts.map((part) => part.code));
    const last = ref?.site === site ? textValue(note.fm.neato_sync) : "";
    if (parts.some((part) => part.before) && theirs !== mine && theirs !== last) {
      const go = await ask(this.app, last ? "Changed on Neato" : `${name} is already on Neato`, (el) => {
        el.createEl("p", { text: `${site} has a different version of this Power-Up. Sending this one replaces it.` });
      }, [{ label: "Replace Neato's", value: true, warning: true }]);
      if (!go) return;
    }

    const changed = parts.filter((part) => textFingerprint(part.before?.content ?? "") !== textFingerprint(part.code));
    const progress = new Notice("Sending the Power-Up to Neato…", 0);
    try {
      try {
        for (const part of changed) await this.api.saveFile(site, part.path, `${part.code}\n`, part.before?.hash);
      } catch (error) {
        if (error instanceof NeatoError && error.status === 403) {
          throw new Error("only a Full access key can change Power-Ups. Make one at neato.pub/keys, for this site only.");
        }
        throw error;
      }
      await this.publisher.updateNote(file, (fm) => {
        fm.neato_power_up = `${site}/${name}`;
        fm.neato_sync = mine;
      });
      const result = await this.publisher.waitForPublish(site, await this.api.publishSite(site));
      if (result === "success") {
        new Notice(`🔌 ${name} is on ${site}.`);
        return;
      }
      new Notice(this.publisher.publishProblem(result), 12000);
      if (result !== "failed" || changed.length === 0) return;
    } finally {
      progress.hide();
    }
    await this.offerUndo(file, site, name, changed, theirs);
  }

  /** A Power-Up that breaks the build would stop everything else from publishing too. */
  private async offerUndo(file: TFile, site: string, name: string, changed: Part[], theirs: string) {
    const fresh = changed.every((part) => !part.before);
    const go = await ask(this.app, "Your site couldn't be built", (el) => {
      el.createEl("p", { text: `The site people see hasn't changed, but nothing new can be published until ${name} is fixed or taken out.` });
    }, [{ label: fresh ? "Take it out" : "Put the last version back", value: true, main: true }], "Leave it");
    if (!go) return;

    for (const { path, before } of changed) {
      if (before) await this.api.saveFile(site, path, before.content);
      else await this.api.deleteFile(site, path);
    }
    await this.publisher.updateNote(file, (fm) => {
      if (fresh) delete fm.neato_sync;
      else fm.neato_sync = theirs;
    });
    const result = await this.publisher.waitForPublish(site, await this.api.publishSite(site));
    if (result === "success") new Notice(fresh ? `${name} is off ${site}, and your site publishes again.` : `The last version of ${name} is back, and your site publishes again.`, 8000);
    else new Notice(`${this.publisher.publishProblem(result)} Taking ${name} back out didn't fix it.`, 12000);
  }
}

function mark(files: string[]): string {
  return textFingerprint(files.map(textFingerprint).join(" "));
}
