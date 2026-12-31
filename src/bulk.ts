// Publishes every note in a folder. Pages are saved one at a time and the site is
// published once at the end. Running it again skips whatever is already up to date,
// so a run that stopped half way just picks up where it left off.

import { App, ButtonComponent, FuzzySuggestModal, Modal, moment as obsidianMoment, Notice, TFile, TFolder } from "obsidian";
import { errorMessage } from "./errors";
import { FilePublisher, isSiteFile } from "./files";
import { ask, listOf } from "./modals";
import { NeatoApi, NeatoError, NoBlogError, NeatoPage } from "./neatoapi";
import { fingerprint, localImages, parsePageRef } from "./notetext";
import { PageIndex } from "./pageindex";
import { Note, Publisher } from "./publisher";
import { isPowerUp } from "./powerups";
import { isTemplate } from "./templates";
import { NeatoSettings } from "./types";
import { textValue } from "./values";

const moment = obsidianMoment as unknown as typeof import("moment");

const TRY_FIRST = 10;
const BUSY_WAIT_MS = 60_000;

interface Item {
  file: TFile;
  page: NeatoPage | null; // null makes a new one
  known: boolean; // the note already says which page it is
  path: string | null;
  day: string;
  spot: string | null; // where its page should move to
  spotTaken: boolean; // a run that stopped part way may have left a copy there
}

interface Skipped {
  file: TFile;
  why: string;
}

export interface Plan {
  items: Item[];
  files: TFile[]; // scripts, stylesheets and the like
  skipped: Skipped[];
  unpublished: number;
  moved: number; // notes that were on another site until now
  separate: Map<string, number>; // new ones going in a folder of their own
  names: Set<string>; // file names already used on Neato
}

interface Result {
  created: number;
  updated: number;
  moved: number;
  same: number;
  skipped: Skipped[];
  needsPublish: boolean;
  stopped: string | null;
}

export class BulkPublisher {
  private running = false;
  private files: FilePublisher;

  constructor(private app: App, private settings: NeatoSettings, private api: NeatoApi, private publisher: Publisher) {
    this.files = new FilePublisher(app, settings, api, publisher);
  }

  async run() {
    if (this.running) {
      new Notice("⏳ Already publishing a folder.");
      return;
    }
    if (!this.settings.apiKey || !this.settings.site) {
      new Notice("Add your Neato API key and pick a site in the plugin settings first.");
      return;
    }
    this.running = true;
    try {
      const folder = await pickFolder(this.app, "Pick a folder to publish. Folders inside it are included.");
      if (folder) await this.publishFolder(folder);
    } catch (error) {
      console.error("Neato Publisher: couldn't publish the folder", error);
      new Notice(`❌ Couldn't publish the folder: ${errorMessage(error)}`, 10000);
    } finally {
      this.running = false;
    }
  }

  private async publishFolder(folder: TFolder) {
    const looking = new Notice(`Looking through ${folder.path}…`, 0);
    let plan: Plan;
    try {
      plan = await this.plan(notesIn(folder));
    } finally {
      looking.hide();
    }
    const chosen = await this.confirm(folder, plan);
    if (!chosen) return;
    const { items, files } = chosen;

    const progress = new ProgressModal(this.app);
    progress.open();
    let result: Result;
    let published = "";
    try {
      result = await this.send(items, plan, progress, files);
      if (result.needsPublish && !result.stopped) {
        progress.say("Publishing your site…");
        const line = await this.api.publishSite(this.settings.site);
        const outcome = await this.publisher.waitForPublish(this.settings.site, line);
        published = outcome === "success" ? "" : this.publisher.publishProblem(outcome);
      }
    } finally {
      progress.finish();
    }
    await this.report(result, published, plan.items.length + plan.files.length - items.length - files.length);
  }

  // ===== Working out what to do =====

  async plan(files: TFile[]): Promise<Plan> {
    const site = this.settings.site;
    const index = new PageIndex(await this.api.pages(site), (created) => moment.unix(created).format("YYYY-MM-DD"));
    const plan: Plan = { items: [], files: [], skipped: [], unpublished: 0, moved: 0, separate: new Map(), names: index.names };
    const taken = new Map<string, TFile>();

    for (const file of files) {
      const skip = (why: string) => plan.skipped.push({ file, why });
      let note: Note;
      let date: string;
      try {
        note = await this.publisher.readNote(file);
        if (isTemplate(note.fm)) {
          skip("it's a template. Publish it by itself");
          continue;
        }
        if (isPowerUp(note.fm)) {
          skip("it's a Power-Up. Publish it by itself");
          continue;
        }
        if (isSiteFile(note.fm)) {
          plan.files.push(file);
          continue;
        }
        if (this.publisher.statusOf(note) !== "published") {
          plan.unpublished++;
          continue;
        }
        date = this.publisher.dateOf(note.fm);
      } catch (error) {
        skip(errorMessage(error));
        continue;
      }

      const type = textValue(note.fm.type).trim().toLowerCase();
      if (type && type !== "post" && type !== "page" && !type.includes(".")) {
        skip(`its type is "${type}", not a post or page`);
        continue;
      }
      if (!note.body) {
        skip("it's empty");
        continue;
      }
      if (!date && type !== "page") {
        skip("it has no date");
        continue;
      }
      const photos = localImages(note.body);
      if (photos.length > 0) {
        skip(`it has photos that are only in your vault (${photos[0]}). Publish it by itself, or upload them first`);
        continue;
      }

      const ref = parsePageRef(note.fm.neato);
      let known = ref?.site === site;
      const day = date.slice(0, 10);
      let page: NeatoPage | null;
      let path: string | null;
      if (ref && known) {
        page = index.byId.get(ref.page) ?? null;
        path = page?.address ?? this.publisher.pathOf(note.fm);
        if (!page) {
          // A run that stopped right after moving it.
          const moved = this.publisher.separateSpot(note.fm, ref.page, path);
          page = (moved && index.byId.get(moved)) || null;
          known = false;
        }
        if (!page) {
          skip("its page was deleted or renamed on Neato");
          continue;
        }
      } else {
        path = this.publisher.plannedPath(note);
        page = index.find(path, this.publisher.slugOf(note), day);
        if (page?.address) path = page.address;
      }

      const spot = page ? page.page : path;
      const other = spot ? taken.get(spot) : undefined;
      if (other) {
        skip(`it has the same address as ${other.path}`);
        continue;
      }
      if (spot) taken.set(spot, file);
      if (ref && ref.site !== site) plan.moved++;
      const target = page ? this.publisher.separateSpot(note.fm, page.page, page.address) : null;
      const separate = page ? "" : this.publisher.separateFolder(note.fm);
      if (separate) plan.separate.set(separate, (plan.separate.get(separate) ?? 0) + 1);
      plan.items.push({ file, page, known, path, day, spot: target, spotTaken: target !== null && index.byId.has(target) });
    }

    // Notes that aren't linked to a page yet come first, so "first 10" moves on each time. Newest first.
    plan.items.sort((a, b) => Number(a.known) - Number(b.known) || b.day.localeCompare(a.day));
    return plan;
  }

  private async confirm(folder: TFolder, plan: Plan): Promise<{ items: Item[]; files: TFile[] } | null> {
    const { items, files, skipped, unpublished, moved } = plan;
    const site = this.settings.site;
    const total = items.length + files.length;
    const count = (test: (item: Item) => boolean) => items.filter(test).length;
    const fresh = count((i) => !i.page);
    const matched = count((i) => i.page !== null && !i.known);
    const known = count((i) => i.known);
    const moving = items.filter((i) => i.spot);

    const choice = await ask<"all" | "first">(this.app, `Publish ${folder.name} to ${site}`, (el) => {
      if (total === 0) el.createEl("p", { text: "There's nothing to send from this folder." });
      const lines = [
        known ? `${known} already published from here (only the ones that changed are sent)` : "",
        matched ? `${matched} already on your site, to update from your notes` : "",
        fresh ? `${fresh} new` : "",
        ...[...plan.separate].map(([name, n]) => `${n} of the new ones go in the ${name} folder`),
        moving.length > 0 ? `${moving.length} to move to the ${moving[0].spot?.split("/")[0]} folder (their addresses stay the same)` : "",
        files.length > 0 ? `${files.length} script${files.length === 1 ? "" : "s"} or other files (only the ones that changed are sent)` : "",
        unpublished ? `${unpublished} left out because their status isn't published` : "",
      ].filter(Boolean);
      if (lines.length > 0) listOf(el, "What's in this folder:", lines);
      if (moved > 0) el.createEl("p", { text: `${moved} of these are on another Neato site now. They'll follow ${site} from here on.` });
      if (fresh > 0 && !this.settings.addressFormat.trim()) {
        el.createEl("p", { text: "Post address is blank in the settings, so Neato will choose the addresses for the new ones." });
      }
      if (skipped.length > 0) listSkipped(el, `${skipped.length} can't be sent:`, skipped);
      if (total > 0) el.createEl("p", { text: "Nothing is posted to Mastodon. Your site is published once at the end." });
    }, total === 0 ? [] : [
      ...(items.length > TRY_FIRST ? [{ label: `Send ${TRY_FIRST} to try`, value: "first" as const }] : []),
      { label: `Send all ${total}`, value: "all" as const, main: true },
    ], total === 0 ? "Close" : "Cancel");
    if (!choice) return null;
    return choice === "first" ? { items: items.slice(0, TRY_FIRST), files: [] } : { items, files };
  }

  // ===== Sending =====

  async send(items: Item[], plan: Plan, progress: { say(text: string): void; stopped: boolean }, files: TFile[] = []): Promise<Result> {
    const result: Result = { created: 0, updated: 0, moved: 0, same: 0, skipped: [], needsPublish: false, stopped: null };
    // So links between notes work even when the other note is later in the line.
    const paths = new Map<string, string>();
    for (const item of plan.items) if (item.path) paths.set(item.file.path, item.path);

    const jobs = [
      ...items.map((item) => ({ file: item.file, run: () => this.sendOne(item, paths, plan.names, result) })),
      ...files.map((file) => ({ file, run: () => this.sendFile(file, result) })),
    ];

    let failures = 0;
    for (let i = 0; i < jobs.length; i++) {
      const { file, run } = jobs[i];
      if (progress.stopped) {
        result.stopped = "You stopped it.";
        break;
      }
      progress.say(`${i + 1} of ${jobs.length}: ${file.basename}`);
      try {
        await this.withRetry(run, progress);
        failures = 0;
      } catch (error) {
        console.error(`Neato Publisher: ${file.path}`, error);
        result.skipped.push({ file, why: errorMessage(error) });
        const refused = error instanceof NoBlogError || (error instanceof NeatoError && [401, 403, 429].includes(error.status));
        // A problem with one note isn't a reason to stop. A dead connection is.
        const down = !(error instanceof NeatoError) || error.status >= 500;
        failures = down ? failures + 1 : 0;
        if (refused || failures >= 3) {
          if (error instanceof NoBlogError) result.skipped.pop(); // it's about the site, not this note
          result.stopped = error instanceof NoBlogError ? error.message
            : refused ? `Neato turned it away: ${errorMessage(error)}` : "Three notes in a row failed.";
          break;
        }
      }
    }
    return result;
  }

  private async sendOne(item: Item, paths: Map<string, string>, names: Set<string>, result: Result) {
    const { publisher } = this;
    const site = this.settings.site;
    const release = publisher.hold(item.file);
    if (!release) throw new Error("it's being published by itself right now");
    try {
      const note = await publisher.readNote(item.file);
      const body = publisher.resolveLinks(note.body, item.file, false, paths).text;

      if (!item.page) {
        const saved = await publisher.createPage(item.file, site, note, body, false, { publish: false, share: false, names });
        await publisher.remember(item.file, site, saved.page);
        result.created++;
        result.needsPublish = true;
        return;
      }

      let existing = await this.api.page(site, item.page.page);
      if (!existing) throw new Error("its page isn't on Neato any more");
      const last = textValue(note.fm.neato_sync);
      if (item.known && last && last !== fingerprint(existing)) {
        result.skipped.push({ file: item.file, why: "it was changed on Neato. Publish it by itself to choose which version to keep" });
        return;
      }
      if (item.spot) {
        existing = await publisher.movePage(site, existing, item.spot, item.spotTaken);
        await publisher.remember(item.file, site, existing);
        result.moved++;
        result.needsPublish = true;
      }
      const changes = publisher.changesFor(existing, note, body, false);
      if (publisher.alreadyMatches(existing, changes)) {
        if (!item.known || !last) await publisher.remember(item.file, site, existing);
        if (existing.status !== "live") result.needsPublish = true; // saved by a run that didn't finish
        if (!item.spot) result.same++;
        return;
      }
      const saved = await this.api.changePage(site, existing.page, { ...changes, hash: existing.hash });
      await publisher.remember(item.file, site, saved.page);
      if (!item.spot) result.updated++;
      result.needsPublish = true;
    } finally {
      release();
    }
  }

  private async sendFile(file: TFile, result: Result) {
    const release = this.publisher.hold(file);
    if (!release) throw new Error("it's being published by itself right now");
    try {
      const outcome = await this.files.sendQuietly(file, await this.publisher.readNote(file));
      if (typeof outcome === "object") {
        result.skipped.push({ file, why: outcome.skipped });
        return;
      }
      result[outcome]++;
      // Neato doesn't say whether a file is live, and a run that stopped early may have left it saved but not published.
      result.needsPublish = true;
    } finally {
      release();
    }
  }

  /** Waits a minute and tries again when Neato says we're going too fast. */
  private async withRetry(work: () => Promise<void>, progress: { say(text: string): void; stopped: boolean }) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await work();
      } catch (error) {
        if (!(error instanceof NeatoError) || error.status !== 429 || attempt >= 3 || progress.stopped) throw error;
        progress.say("Neato asked us to slow down. Trying again in a minute…");
        await new Promise((resolve) => window.setTimeout(resolve, BUSY_WAIT_MS));
      }
    }
  }

  private async report(result: Result, publishProblem: string, left: number) {
    const { created, updated, moved, same, skipped, stopped, needsPublish } = result;
    await ask(this.app, stopped ? "Stopped early" : "Folder published", (el) => {
      if (stopped) el.createEl("p", { text: stopped });
      listOf(el, "What happened:", [`${created} new`, ...(moved ? [`${moved} moved to their own folder`] : []), `${updated} updated`, `${same} already up to date`]);
      if (publishProblem) el.createEl("p", { text: publishProblem });
      if (stopped && needsPublish) {
        el.createEl("p", { text: "What was sent is saved on Neato, but isn't on your site yet. Run this folder again to carry on." });
      } else if (left > 0) {
        el.createEl("p", { text: `${left} more to go. Run this folder again to send them.` });
      }
      if (skipped.length > 0) listSkipped(el, `${skipped.length} not sent:`, skipped);
    }, [], "Close");
  }
}

function listSkipped(el: HTMLElement, intro: string, skipped: Skipped[]) {
  const shown = skipped.slice(0, 100).map(({ file, why }) => `${file.basename}: ${why}`);
  if (skipped.length > 100) shown.push(`…and ${skipped.length - 100} more`);
  listOf(el, intro, shown);
}

export function notesIn(folder: TFolder): TFile[] {
  return folder.children.flatMap((child) =>
    child instanceof TFolder ? notesIn(child) : child instanceof TFile && child.extension === "md" ? [child] : []
  );
}

export function pickFolder(app: App, hint: string): Promise<TFolder | null> {
  return new Promise((resolve) => new FolderPicker(app, hint, resolve).open());
}

class FolderPicker extends FuzzySuggestModal<TFolder> {
  constructor(app: App, hint: string, private done: (folder: TFolder | null) => void) {
    super(app);
    this.setPlaceholder(hint);
  }

  getItems(): TFolder[] {
    return this.app.vault.getAllLoadedFiles().filter((f): f is TFolder => f instanceof TFolder && !f.isRoot());
  }

  getItemText(folder: TFolder): string {
    return folder.path;
  }

  onChooseItem(folder: TFolder) {
    this.done(folder);
  }

  onClose() {
    super.onClose();
    // Obsidian closes the picker just before it reports the choice.
    window.setTimeout(() => this.done(null), 50);
  }
}

class ProgressModal extends Modal {
  stopped = false;
  private finished = false;
  private text!: HTMLElement;

  onOpen() {
    this.modalEl.addClass("neato-modal");
    this.titleEl.setText("Sending to Neato");
    this.text = this.contentEl.createEl("p", { text: "Starting…" });
    this.contentEl.createEl("p", { cls: "setting-item-description", text: "Keep Obsidian open. If you stop, run it again later to carry on." });
    const row = this.contentEl.createDiv({ cls: "modal-button-container" });
    new ButtonComponent(row).setButtonText("Stop").onClick(() => this.close());
  }

  say(text: string) {
    this.text.setText(text);
  }

  finish() {
    this.finished = true;
    this.close();
  }

  onClose() {
    if (this.finished) return;
    this.stopped = true;
    new Notice("Stopping after this note…");
  }
}
