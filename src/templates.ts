// Notes that hold a Neato template: neato_template says which one, and the
// first ```html block is the template. The rest of the note stays in Obsidian.

import { App, Notice, TFile } from "obsidian";
import { ask, listOf } from "./modals";
import { NeatoApi, NeatoTemplate } from "./neatoapi";
import { codeBlock, lineChanges, parsePageRef, replaceCodeBlock, textFingerprint } from "./notetext";
import type { Note, Publisher } from "./publisher";
import { NeatoSettings } from "./types";
import { textValue } from "./values";

export function isTemplate(fm: Record<string, unknown> | undefined): boolean {
  return textValue(fm?.neato_template).trim() !== "";
}

export class TemplatePublisher {
  constructor(private app: App, private settings: NeatoSettings, private api: NeatoApi, private publisher: Publisher) {}

  async publish(file: TFile, note: Note) {
    const { site } = this.settings;
    const { name, from } = this.nameOf(note);
    const html = codeBlock(note.body);
    if (!html) {
      new Notice("Put the template in a code block that starts with ```html.", 8000);
      return;
    }
    // Neato can't build the site at all when a template includes itself.
    const own = name.replace(/\.(html|php)$/i, "");
    if (new RegExp(`\\{templates/${own.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\.(html|php))?\\}`, "i").test(html)) {
      new Notice(`Not sent: this template includes itself ({templates/${own}}). Is it the right code for ${name}?`, 12000);
      return;
    }
    if (from && from !== site) {
      const go = await ask(this.app, "Different site", (el) => {
        el.createEl("p", { text: `This template is on ${from}, but the plugin is set to ${site}. Send it to ${site}?` });
      }, [{ label: `Send to ${site}`, value: true, main: true }]);
      if (!go) return;
    }

    const existing = await this.api.template(site, name);
    if (existing && textFingerprint(existing.content) !== textFingerprint(html)) {
      const last = from === site ? textValue(note.fm.neato_sync) : "";
      if (last !== textFingerprint(existing.content)) {
        const choice = await this.askWhich(name, html, existing, last !== "");
        if (choice === "pull") await this.bringIn(file, site, existing);
        if (choice !== "send") return;
      }
    }

    const progress = new Notice("Sending the template to Neato…", 0);
    try {
      let saved = name;
      if (!existing) saved = (await this.api.createTemplate(site, own, html)).template;
      else if (textFingerprint(existing.content) !== textFingerprint(html)) await this.api.saveTemplate(site, name, html, existing.hash);
      await this.remember(file, site, saved, html);
      const result = await this.publisher.waitForPublish(site, await this.api.publishSite(site));
      if (result !== "success") new Notice(this.publisher.publishProblem(result), 12000);
      else new Notice(existing ? `🎨 Updated ${saved} on Neato.` : `🎨 Made ${saved} on Neato.`);
    } finally {
      progress.hide();
    }
  }

  async pull(file: TFile, note: Note) {
    const { name, from } = this.nameOf(note);
    const site = from ?? this.settings.site;
    const theirs = await this.api.template(site, name);
    if (!theirs) {
      new Notice(`${name} isn't on Neato.`);
      return;
    }
    const mine = codeBlock(note.body) ?? "";
    if (textFingerprint(mine) === textFingerprint(theirs.content)) {
      await this.remember(file, site, name, mine);
      new Notice("This note already matches Neato.");
      return;
    }
    const go = await ask(this.app, `Get ${name} from Neato`, (el) => showChanges(el, mine, theirs.content), [
      { label: "Update this note", value: true, main: true },
    ]);
    if (go) await this.bringIn(file, site, theirs);
  }

  private askWhich(name: string, html: string, existing: NeatoTemplate, sentBefore: boolean) {
    return ask<"send" | "pull">(this.app, sentBefore ? "Changed on Neato" : `${name} is already on Neato`, (el) => {
      el.createEl("p", {
        text: sentBefore
          ? `${name} was changed on Neato since you last sent it from here.`
          : `Your site already has ${name}, and it's different from this note.`,
      });
      showChanges(el, html, existing.content);
    }, [
      { label: "Replace Neato's", value: "send", warning: true },
      { label: "Get Neato's version", value: "pull", main: true },
    ]);
  }

  private async bringIn(file: TFile, site: string, theirs: NeatoTemplate) {
    await this.app.vault.process(file, (content) => replaceCodeBlock(content, theirs.content));
    await this.remember(file, site, theirs.template, theirs.content);
    new Notice("⬇️ This note now matches Neato.");
  }

  private async remember(file: TFile, site: string, name: string, html: string) {
    await this.publisher.updateNote(file, (fm) => {
      fm.neato_template = `${site}/${name}`;
      fm.neato_sync = textFingerprint(html);
    });
  }

  /** post, post.html, or my-site/post.html once it has been sent. */
  private nameOf(note: Note): { name: string; from: string | null } {
    const text = textValue(note.fm.neato_template).trim();
    const ref = parsePageRef(text);
    const name = ref ? ref.page : text;
    return { name: /\.(html|php)$/i.test(name) ? name : `${name}.html`, from: ref ? ref.site : null };
  }
}

function showChanges(el: HTMLElement, mine: string, theirs: string) {
  const { added, removed } = lineChanges(mine, theirs);
  const short = (lines: string[]) => {
    const shown = lines.slice(0, 8).map((line) => (line.length > 120 ? `${line.slice(0, 120)}…` : line));
    return lines.length > 8 ? [...shown, `…and ${lines.length - 8} more`] : shown;
  };
  if (added.length > 0) listOf(el, "Only on Neato:", short(added));
  if (removed.length > 0) listOf(el, "Only in this note:", short(removed));
  if (added.length + removed.length === 0) el.createEl("p", { text: "Only the order or spacing is different." });
}
