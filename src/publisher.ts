import { App, MarkdownView, moment as obsidianMoment, normalizePath, Notice, parseYaml, stringifyYaml, TFile } from "obsidian";
import { errorMessage } from "./errors";
import { FilePublisher, isSiteFile } from "./files";
import { MastodonPoster, TootDraft } from "./mastodonposter";
import { MastodonModalResult, MastodonPostModal } from "./mastodonpostmodal";
import { ask, askDetails, listOf } from "./modals";
import { FrontMatter, NeatoApi, NeatoFullPage, NeatoLine, NeatoPage, PageChanges, SavedPage } from "./neatoapi";
import {
  buildFrontMatter, defaultPath, fillAddress, fingerprint, firstWords, lineChanges, LinkTarget, locationOf, noteName,
  parsePageRef, publishedTags, replaceBody, resolveBody, restoreBody, slugify, splitNote, tidyPath,
} from "./notetext";
import { fileName, PageIndex } from "./pageindex";
import { PhotoUploader } from "./photos";
import { isPowerUp, PowerUpPublisher } from "./powerups";
import { isTemplate, TemplatePublisher } from "./templates";
import { NeatoSettings } from "./types";
import { textValue } from "./values";

const moment = obsidianMoment as unknown as typeof import("moment");

const LINE_CHECK_MS = 2000;
const LINE_CHECKS = 90; // about three minutes

export interface Note {
  fm: FrontMatter;
  body: string;
}

export interface StatusOptions {
  toot: boolean; // without the window: the status window already asked
  keepPlace: boolean; // don't file the note with the posts
}

type PublishResult = NeatoLine["status"] | "timeout" | "not-started";

export class Publisher {
  readonly mastodon: MastodonPoster;
  private photos: PhotoUploader;
  private templates: TemplatePublisher;
  private powerUps: PowerUpPublisher;
  private files: FilePublisher;
  // Notes being sent right now, so a second tap can't make a second page or toot.
  private busy = new Set<TFile>();

  constructor(
    private app: App,
    private settings: NeatoSettings,
    private api: NeatoApi,
    private saveSettings: () => Promise<void>
  ) {
    this.mastodon = new MastodonPoster(settings);
    this.photos = new PhotoUploader(app, settings, api);
    this.templates = new TemplatePublisher(app, settings, api, this);
    this.powerUps = new PowerUpPublisher(app, settings, api, this);
    this.files = new FilePublisher(app, settings, api, this);
  }

  // ===== Commands =====

  publish(file: TFile): Promise<void> {
    return this.exclusive(file, "Couldn't publish", async () => {
      await this.publishNote(file);
    });
  }

  /**
   * Publishes a status that OMG.lol Publisher made a note for. Gives back its link: the toot,
   * or the post when there isn't one. Null means it isn't on Neato (and a notice said why).
   */
  async publishStatus(file: TFile, options: StatusOptions): Promise<{ link: string } | null> {
    let link: string | null = null;
    await this.exclusive(file, "Couldn't publish to Neato", async () => {
      const page = await this.publishNote(file, options);
      if (!page) return;
      const toot = textValue((await this.readNote(file)).fm.mastodon).trim();
      link = /^https?:\/\//.test(toot) ? toot : page.url ?? null;
    });
    return link ? { link } : null;
  }

  delete(file: TFile): Promise<void> {
    return this.exclusive(file, "Couldn't delete", () => this.deletePage(file));
  }

  pull(file: TFile): Promise<void> {
    return this.exclusive(file, "Couldn't get the page", async () => {
      const note = await this.readNote(file);
      if (isTemplate(note.fm)) return this.templates.pull(file, note);
      const ref = parsePageRef(note.fm.neato);
      const page = ref && (await this.api.page(ref.site, ref.page));
      if (!ref || !page) new Notice(ref ? "This page isn't on Neato any more." : "This note isn't on Neato.");
      else await this.pullPage(file, ref.site, note, page);
    });
  }

  /** Uploads the note's photos without publishing it. */
  uploadPhotos(file: TFile): Promise<void> {
    return this.exclusive(file, "Couldn't upload", async () => {
      if (!this.settings.apiKey || !this.settings.site) {
        new Notice("Add your Neato API key and pick a site in the plugin settings first.");
        return;
      }
      const { ready, problems } = this.photos.find((await this.readNote(file)).body, file);
      if (ready.size > 0) await this.photos.upload(file, ready);
      if (problems.length > 0) new Notice(`Not uploaded:\n${problems.join("\n")}`, 10000);
      else if (ready.size === 0) new Notice("This note has no photos to upload.");
    });
  }

  toot(file: TFile): Promise<void> {
    return this.exclusive(file, "Couldn't post to Mastodon", () => this.tootNote(file));
  }

  /** The note's address on the web, if it has been published from here. */
  urlFor(file: TFile): string | null {
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
    const own = isSiteFile(fm) ? this.files.whereIs(fm) : null;
    if (own?.from) return `${this.domainOf(own.from)}/${own.path}`;
    const ref = parsePageRef(fm?.neato);
    const path = fm && this.pathOf(fm);
    return ref && path ? this.domainOf(ref.site) + path : null;
  }

  // Notes only keep the path, so moving the site to another domain doesn't touch them.
  private domainOf(site: string): string {
    return (site === this.settings.site && this.settings.siteUrl) || `https://${site}.neato.town`;
  }

  /** The note's path on its site: its location, its date and slug, or where Neato puts the file by itself. */
  pathOf(fm: FrontMatter): string | null {
    const ref = parsePageRef(fm.neato);
    if (!ref) return null;
    return locationOf(fm) || this.slugPath(fm, textValue(fm.slug).trim()) || defaultPath(ref.page);
  }

  /** Where Post address puts a slug, or "" when it can't say. */
  private slugPath(fm: FrontMatter, slug: string): string {
    if (!slug) return "";
    if (this.isPage(fm)) return fillAddress("/{slug}/", slug, "");
    const format = this.settings.addressFormat.trim();
    try {
      const date = this.dateOf(fm);
      return format.includes("{slug}") && date ? fillAddress(format, slug, date) : "";
    } catch {
      return ""; // a date we can't read
    }
  }

  /**
   * Keeps slug and location in line with the page's real address. The slug is shared with
   * other places a note is published, so location is only for an address the slug can't explain.
   */
  private rememberAddress(fm: FrontMatter, address: string) {
    if (!this.isPage(fm)) {
      const slug = address.split("/").filter(Boolean).pop() ?? "";
      // A weblog.lol post (entry) without a slug has one there we don't know. Ours could move it.
      if (!textValue(fm.slug).trim() && !textValue(fm.entry).trim() && this.slugPath(fm, slug) === address) fm.slug = slug;
      if (locationOf(fm) && this.slugPath(fm, textValue(fm.slug).trim()) === address) delete fm.location;
    }
    if (this.pathOf(fm) !== address) fm.location = address;
  }

  isTemplate(file: TFile): boolean {
    return isTemplate(this.app.metadataCache.getFileCache(file)?.frontmatter);
  }

  isOnNeato(file: TFile): boolean {
    return parsePageRef(this.app.metadataCache.getFileCache(file)?.frontmatter?.neato) !== null;
  }

  private async exclusive(file: TFile, failed: string, work: () => Promise<void>) {
    const release = this.hold(file);
    if (!release) {
      new Notice("⏳ Still working on this note. Try again once it's done.");
      return;
    }
    try {
      await work();
    } catch (error) {
      console.error(`Neato Publisher: ${failed}`, error);
      new Notice(`❌ ${failed}: ${errorMessage(error)}`, 10000);
    } finally {
      release();
    }
  }

  /** Marks a note as being sent. Null means it already is; otherwise call the result when done. */
  hold(file: TFile): (() => void) | null {
    if (this.busy.has(file)) return null;
    this.busy.add(file);
    return () => this.busy.delete(file);
  }

  // ===== Publishing =====

  /** Gives back the page when it was sent. With `status`, the toot goes out without its window. */
  private async publishNote(file: TFile, status?: StatusOptions): Promise<NeatoFullPage | void> {
    const site = this.settings.site;
    if (!this.settings.apiKey || !site) {
      new Notice("Add your Neato API key and pick a site in the plugin settings first.");
      return;
    }

    let note = await this.readNote(file);
    if (isTemplate(note.fm)) return this.templates.publish(file, note);
    if (isPowerUp(note.fm)) return this.powerUps.publish(file, note);
    if (isSiteFile(note.fm)) return this.files.publish(file, note);
    if (!["published", "draft"].includes(this.statusOf(note))) {
      if (!(await this.fillInDetails(file, note))) return;
      note = await this.readNote(file);
    }
    if (!note.body) {
      new Notice("This note is empty.");
      return;
    }

    const draft = this.statusOf(note) === "draft";
    const { missing } = this.resolveLinks(note.body, file, false);
    if (!(await this.checkFirst(file, note, missing))) return;
    note = await this.readNote(file); // it has the photos' new links now
    const { text: body } = this.resolveLinks(note.body, file, false);

    // A note from another site (a test site, say) becomes a new page here.
    const ref = parsePageRef(note.fm.neato);
    if (ref && ref.site !== site) {
      const go = await ask(this.app, "Different site", (el) => {
        el.createEl("p", { text: `This note is on ${ref.site}, but the plugin is set to ${site}. Publish it to ${site} too?` });
        el.createEl("p", { text: `The note will follow ${site} from now on. The page on ${ref.site} stays as it is.` });
      }, [{ label: `Publish to ${site}`, value: true, main: true }]);
      if (!go) return;
    }

    let existing: NeatoFullPage | null = null;
    if (ref && ref.site === site) {
      existing = await this.api.page(site, ref.page);
      if (!existing) {
        const again = await ask(this.app, "Not on Neato any more", (el) => {
          el.createEl("p", { text: `${ref.page} was deleted or renamed on Neato. Make a new page from this note?` });
        }, [{ label: "Make a new page", value: true, main: true }]);
        if (!again) return;
      } else {
        const choice = await this.confirmOverwrite(note, existing);
        if (choice === "pull") await this.pullPage(file, site, note, existing);
        if (choice !== "send") return;
      }
    }

    let names = new Set<string>();
    if (!existing) {
      const index = new PageIndex(await this.api.pages(site), (created) => moment.unix(created).format("YYYY-MM-DD"));
      names = index.names;
      const match = this.findSamePage(index, note);
      if (match) {
        const choice = await ask<"update" | "new">(this.app, "Already on Neato?", (el) => {
          el.createEl("p", { text: "Your site already has a page that looks like this note:" });
          el.createEl("p", { text: `${match.title || match.page} (${match.address ?? match.page})` });
          el.createEl("p", { text: "Updating replaces its text with this note." });
        }, [
          { label: "Make a new page", value: "new" },
          { label: "Update that page", value: "update", main: true },
        ]);
        if (!choice) return;
        if (choice === "update") existing = await this.api.page(site, match.page);
      }
    }

    const progress = new Notice(draft ? "Saving to Neato…" : "Publishing to Neato…", 0);
    let page: NeatoFullPage;
    let published: PublishResult | null = null;
    // A draft only needs a publish when it has to come off the site.
    const wasLive = existing?.status === "live" || existing?.status === "edited";
    try {
      const spot = existing && this.separateSpot(note.fm, existing.page, existing.address);
      if (existing && spot) {
        existing = await this.movePage(site, existing, spot, (await this.api.page(site, spot)) !== null);
        await this.remember(file, site, existing);
      }
      const saved = existing
        ? await this.api.changePage(site, existing.page, {
          ...this.changesFor(existing, note, body, draft), hash: existing.hash, publish: !draft || wasLive,
        })
        : await this.createPage(file, site, note, body, draft, {
          publish: !draft, share: this.settings.mastodonMode === "neato" && (status?.toot ?? true) && this.mayToot(note.fm), names,
        });
      page = saved.page;
      await this.remember(file, site, page);
      await this.tidyFile(file, status?.keepPlace);
      if (!draft || wasLive) published = await this.waitForPublish(site, saved.line);
    } finally {
      progress.hide();
    }

    if (published && published !== "success") {
      new Notice(this.publishProblem(published), 12000);
      return page;
    }

    const waiting = this.scheduledFor(note.fm);
    if (draft) new Notice(wasLive ? "📝 Now a draft, and off your site." : "📝 Draft saved to Neato (not public).");
    else if (waiting) new Notice(`🗓️ Scheduled. Neato puts it up ${waiting}.`);
    else new Notice(wasLive ? "🔁 Updated on Neato." : "✅ Published to Neato.");

    if (!draft && !waiting && this.shouldOfferToot(note.fm, page)) {
      if (!status) await this.offerToot(file, note, page);
      else if (status.toot) await this.sendToot(file, note, page);
    }
    return page;
  }

  async createPage(
    file: TFile, site: string, note: Note, body: string, draft: boolean,
    // share: whether Neato's Power-Up should toot it. names: file names already used on Neato.
    then: { publish: boolean; share: boolean; names: Set<string> }
  ): Promise<SavedPage> {
    const title = textValue(note.fm.title).trim();
    const isPage = this.isPage(note.fm);
    let date = this.dateOf(note.fm);
    if (!date) {
      date = moment().format("YYYY-MM-DD HH:mm:ss");
      await this.updateNote(file, (fm) => (fm.date = date));
    }

    const front: FrontMatter = { created: date };
    for (const [key, value] of Object.entries(this.frontMatter(note.fm))) if (value !== null) front[key] = value;
    // Set once, when the post is made. Changing it later can delete a toot Neato already sent.
    if (!isPage && front.fediverse === undefined) {
      front.fediverse = then.share;
    }

    // Neato won't make a page without a title, and names the file after it. So an untitled post
    // borrows its first words, and a post whose file name is taken adds its date. The real title
    // (or none) is put back before it goes live.
    const name = title || this.untitledName(body) || moment(date).format("YYYY-MM-DD HHmm");
    const address = this.addressFor(note.fm, name, date, isPage);
    // Neato puts a post's address inside the blog's folder, so that only decides where the file goes.
    // Its location is what decides where it is on the web.
    if (address) front.location = tidyPath(address);
    // Outside the blog's folder it's a page to Neato, so it stays out of post lists and keeps this address.
    const folder = this.separateFolder(note.fm);
    const place = folder ? `/${folder}${address || `/${slugify(name)}/`}`
      : isPage ? address : address.replace(/^\/blog(?=\/.)/, "");
    const clash = then.names.has(slugify(name));
    const usual = Boolean(title) && !clash;
    const type = textValue(note.fm.type).trim();
    const saved = await this.api.createPage(site, {
      type: isPage || folder ? "page" : type.includes(".") ? type : "blog.post",
      title: clash ? `${name} ${moment(date).format("YYYY-MM-DD HHmm")}` : name,
      body,
      front_matter: front,
      draft: usual ? draft : true,
      publish: usual && then.publish,
      ...(place ? { address: place } : {}),
    });
    then.names.add(fileName(saved.page.page));
    const moved = Boolean(address && saved.page.address) && tidyPath(saved.page.address ?? "") !== tidyPath(address);
    if (usual && !moved) return saved;

    // Saved right away: if the next step fails, trying again updates this page instead of making another.
    await this.remember(file, site, saved.page);
    return this.api.changePage(site, saved.page.page, {
      ...(title ? { title } : {}),
      front_matter: { ...(title ? {} : { title: null }), ...(moved ? { location: tidyPath(address) } : {}) },
      draft,
      hash: saved.page.hash,
      publish: then.publish,
    });
  }

  /** What to send so the page says what the note says. */
  changesFor(existing: NeatoFullPage, note: Note, body: string, draft: boolean): PageChanges {
    const title = textValue(note.fm.title).trim();
    const onNeato = new Set(Object.keys(existing.front_matter).map((key) => key.toLowerCase()));
    const front: FrontMatter = {};
    for (const [key, value] of Object.entries(this.frontMatter(note.fm))) {
      if (value !== null || onNeato.has(key.toLowerCase())) front[key] = value;
    }
    const date = this.dateOf(note.fm);
    if (date) front.created = date;
    // Only sent when it moves the page.
    if (existing.address && front.location === tidyPath(existing.address)) delete front.location;
    if (!title && onNeato.has("title")) front.title = null;
    // Neato marks a new blog post with type: post, which makes it a post in any folder.
    if (this.separateFolder(note.fm)) {
      const key = Object.keys(existing.front_matter).find((k) => k.toLowerCase() === "type");
      if (key && textValue(existing.front_matter[key]).trim().toLowerCase() === "post") front[key] = null;
    }

    return { ...(title ? { title } : {}), body, front_matter: front, draft };
  }

  /** True when sending these changes wouldn't change anything on the page. */
  alreadyMatches(existing: NeatoFullPage, changes: PageChanges): boolean {
    const theirs = new Map(Object.entries(existing.front_matter).map(([key, value]) => [key.toLowerCase(), value]));
    const list = (value: unknown) => JSON.stringify(Array.isArray(value) ? value.map(String) : [String(value)]);
    const same = (key: string, mine: unknown): boolean => {
      const value = theirs.get(key);
      if (mine === null || value === null || value === undefined) return (mine ?? null) === (value ?? null);
      if (key === "tags") return list(publishedTags(value, false)) === list(mine);
      if (key === "created") return moment(String(value)).isSame(moment(String(mine)));
      return list(value) === list(mine);
    };
    return (
      existing.body.trim() === (changes.body ?? "").trim() &&
      (changes.title === undefined || changes.title === textValue(theirs.get("title")).trim()) &&
      (textValue(theirs.get("status")).toLowerCase() === "draft") === Boolean(changes.draft) &&
      Object.entries(changes.front_matter ?? {}).every(([key, value]) => same(key.toLowerCase(), value))
    );
  }

  /** Waits for Neato's line, so "published" really means it's on the web. */
  async waitForPublish(site: string, line: NeatoLine | undefined): Promise<PublishResult> {
    if (!line) return "not-started";
    let misses = 0;
    for (let i = 0; i < LINE_CHECKS; i++) {
      if (line.status !== "queued" && line.status !== "running") return line.status;
      await new Promise((resolve) => window.setTimeout(resolve, LINE_CHECK_MS));
      try {
        line = await this.api.line(site, line.line);
        misses = 0;
      } catch (error) {
        // One dropped connection is fine (phones do that); several in a row aren't.
        if (++misses >= 5) throw error;
      }
    }
    return "timeout";
  }

  publishProblem(result: PublishResult): string {
    switch (result) {
      case "failed": return "❌ Saved to Neato, but the site couldn't be built. The Builds page on Neato says why.";
      case "canceled": return "Saved to Neato, but the publish was canceled.";
      case "timeout": return "⏳ Saved to Neato, but publishing is taking a while. Check the Builds page on Neato.";
      default: return "Saved to Neato, but it didn't start publishing. Publish your site on Neato to finish.";
    }
  }

  /** Renames the note and moves it to its month's folder, for whichever of those are turned on. */
  private async tidyFile(file: TFile, keepPlace = false) {
    try {
      const { fm } = await this.readNote(file);
      const isPage = this.isPage(fm);
      const day = this.dateOf(fm).slice(0, 10);
      const { renameNotes, renamePages, organizeNotes, organizeFolder } = this.settings;

      let name = file.basename;
      if (renameNotes && (!isPage || renamePages)) name = noteName(this.pathOf(fm) ?? "", day) || name;
      let folder = file.parent?.path ?? "/";
      // Notes with the tag for posts outside the blog stay where they are, and so do statuses
      // from OMG.lol Publisher (statuslog is their link on status.lol).
      if (organizeNotes && organizeFolder && !isPage && !keepPlace && day && !textValue(fm.statuslog) && !this.separateFolder(fm)) {
        folder = `${organizeFolder}/${day.slice(0, 4)}/${day.slice(5, 7)}`;
      }

      // Another note may have the name already. This one could be a -2 from last time.
      const pathFor = (n: number) => normalizePath(`${folder}/${name}${n > 1 ? `-${n}` : ""}.md`);
      let n = 1;
      while (pathFor(n) !== file.path && this.app.vault.getAbstractFileByPath(pathFor(n))) n++;
      if (pathFor(n) === file.path) return;

      if (!this.app.vault.getAbstractFileByPath(normalizePath(folder))) await this.app.vault.createFolder(normalizePath(folder));
      await this.app.fileManager.renameFile(file, pathFor(n));
    } catch (error) {
      // The page is already on Neato, so this isn't a reason to stop.
      console.error("Neato Publisher: couldn't rename or move the note", error);
      new Notice(`The note couldn't be renamed or moved: ${errorMessage(error)}`, 8000);
    }
  }

  // ===== Checks before sending =====

  private async fillInDetails(file: TFile, note: Note): Promise<boolean> {
    const values = await askDetails(this.app, {
      title: textValue(note.fm.title).trim(),
      date: this.dateOf(note.fm) || moment().format("YYYY-MM-DD HH:mm:ss"),
      tags: publishedTags(note.fm.tags, false),
      draft: false,
      page: this.isPage(note.fm),
    });
    if (!values) return false;
    await this.updateNote(file, (fm) => {
      if (values.title) fm.title = values.title;
      else delete fm.title;
      fm.date = values.date || moment().format("YYYY-MM-DD HH:mm:ss");
      if (values.tags.length > 0) fm.tags = values.tags;
      else delete fm.tags;
      if (values.page) fm.type = "page";
      else if (textValue(fm.type).toLowerCase() === "page") delete fm.type;
      fm.status = values.draft ? "draft" : "published";
    });
    return true;
  }

  /** Uploads photos (asking first, unless that's turned off) and warns about anything that won't come out right. */
  private async checkFirst(file: TFile, note: Note, links: string[]): Promise<boolean> {
    const { ready, problems } = this.photos.find(note.body, file);
    const automatic = this.settings.uploadPhotos;
    const asking = ready.size > 0 && !automatic;

    if (asking || problems.length > 0 || links.length > 0) {
      const send = ready.size > 0 ? "Upload and send" : "Send anyway";
      const choice = await ask<"send" | "without">(this.app, "Before you publish", (el) => {
        if (ready.size > 0) listOf(el, "These photos are only in your vault. Neato can host them, and their links go into this note:", [...ready.values()].map((f) => f.name));
        if (ready.size > 0 && this.settings.deletePhotos) el.createEl("p", { text: "They're deleted from your vault afterward, unless another note uses them." });
        if (problems.length > 0) listOf(el, "These won't show up on your site:", problems);
        if (links.length > 0) listOf(el, "These notes aren't on Neato yet, so links to them become plain text:", links);
      }, [
        ...(asking ? [{ label: "Send without photos", value: "without" as const }] : []),
        { label: send, value: "send" as const, main: true },
      ]);
      if (!choice) return false;
      if (choice === "without") return true;
    }
    if (ready.size > 0) await this.photos.upload(file, ready);
    return true;
  }

  private async confirmOverwrite(note: Note, existing: NeatoFullPage): Promise<"send" | "pull" | null> {
    const last = textValue(note.fm.neato_sync);
    if (!last || last === fingerprint(existing)) return "send";
    return ask<"send" | "pull">(this.app, "Changed on Neato", (el) => {
      el.createEl("p", { text: "This page was changed on Neato since you last sent it from here." });
      el.createEl("p", { text: "You can bring Neato's version into this note, or replace it with what's in the note." });
    }, [
      { label: "Replace Neato's", value: "send", warning: true },
      { label: "Get Neato's version", value: "pull", main: true },
    ]);
  }

  /** A page that's probably this note already, e.g. one brought in by Neato's weblog.lol import. */
  private findSamePage(index: PageIndex, note: Note): NeatoPage | null {
    const slug = textValue(note.fm.slug).trim();
    const title = textValue(note.fm.title).trim();
    const path = this.plannedPath(note);
    const day = this.dateOf(note.fm).slice(0, 10);
    return index.find(path, this.slugOf(note), day) ?? index.guess(slug, title, day);
  }

  // ===== Getting changes from Neato =====

  /** Brings the page's text and properties into the note, after showing what would change. */
  private async pullPage(file: TFile, site: string, note: Note, page: NeatoFullPage) {
    const resolve = (text: string) => this.resolveLinks(text, file, false).text;
    const names = this.noteNamesByPath(site, file);
    const body = restoreBody(page.body, note.body, resolve, (path) => names.get(tidyPath(path)) ?? null);
    const properties = this.changedProperties(note.fm, page);

    if (body === note.body && properties.size === 0) {
      await this.remember(file, site, page);
      new Notice("This note already matches Neato.");
      return;
    }

    const { removed, added } = lineChanges(note.body, body);
    const short = (lines: string[]) => [
      ...lines.slice(0, 8).map((line) => (line.length > 160 ? `${line.slice(0, 160)}…` : line)),
      ...(lines.length > 8 ? [`…and ${lines.length - 8} more`] : []),
    ];
    const go = await ask(this.app, "Get Neato's version", (el) => {
      if (removed.length > 0) listOf(el, "Taken out of this note:", short(removed));
      if (added.length > 0) listOf(el, "Added to this note:", short(added));
      if (properties.size > 0) listOf(el, "Properties that change:", [...properties.keys()]);
      if (body !== note.body && removed.length + added.length === 0) el.createEl("p", { text: "Only the order or spacing of the text changes." });
    }, [{ label: "Update this note", value: true, main: true }]);
    if (!go) return;

    if (body !== note.body) await this.app.vault.process(file, (content) => replaceBody(content, body));
    await this.updateNote(file, (fm) => {
      for (const [key, value] of properties) {
        if (value === undefined) delete fm[key];
        else fm[key] = value;
      }
    });
    await this.remember(file, site, page);
    new Notice("⬇️ This note now matches Neato.");
  }

  /** Properties that differ on Neato, with their new values. Undefined means it was taken off there. */
  private changedProperties(fm: FrontMatter, page: NeatoFullPage): Map<string, unknown> {
    const changes = new Map<string, unknown>();
    const theirs = page.front_matter;
    const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

    const title = textValue(theirs.title).trim();
    if (title !== textValue(fm.title).trim()) changes.set("title", title || undefined);

    const status = textValue(theirs.status).toLowerCase() === "draft" ? "draft" : "published";
    if (status !== textValue(fm.status).trim().toLowerCase()) changes.set("status", status);

    const created = moment(textValue(theirs.created), ["YYYY-MM-DD HH:mm:ss", "YYYY-MM-DD H:mm", "YYYY-MM-DD", moment.ISO_8601], true);
    const date = this.dateOf(fm);
    if (created.isValid() && (!date || !created.isSame(moment(date)))) changes.set("date", created.format("YYYY-MM-DD HH:mm:ss"));

    // Nested tags kept out of Neato stay in the note.
    const tags = publishedTags(theirs.tags, false);
    const sent = publishedTags(fm.tags, this.settings.skipNestedTags);
    if (!same(tags, sent)) {
      const kept = publishedTags(fm.tags, false).filter((tag) => !sent.includes(tag));
      const all = [...tags, ...kept.filter((tag) => !tags.includes(tag))];
      changes.set("tags", all.length > 0 ? all : undefined);
    }

    // fediverse stays on Neato: an old copy in the note could take down a toot later.
    const handled = new Set(["title", "status", "created", "modified", "uuid", "type", "tags", "fediverse", "location"]);
    if (page.address && this.pathOf(fm) !== tidyPath(page.address)) changes.set("location", tidyPath(page.address));
    const noteKeys = new Map(Object.keys(fm).map((key) => [key.toLowerCase(), key]));
    const mine = this.frontMatter(fm);
    const seen = new Set<string>();
    for (const [key, value] of Object.entries(theirs)) {
      const name = key.toLowerCase();
      seen.add(name);
      if (handled.has(name)) continue;
      const noteKey = noteKeys.get(name) ?? key;
      if (!same(mine[noteKey], value)) changes.set(noteKey, value);
    }
    for (const [key, value] of Object.entries(mine)) {
      const name = key.toLowerCase();
      if (value !== null && !seen.has(name) && !handled.has(name) && name !== "mastodon") changes.set(key, undefined);
    }
    return changes;
  }

  /** Addresses on the site, and the note each one belongs to. */
  private noteNamesByPath(site: string, from: TFile): Map<string, string> {
    const names = new Map<string, string>();
    for (const file of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
      const path = fm && this.pathOf(fm);
      if (!path || parsePageRef(fm?.neato)?.site !== site) continue;
      names.set(path, this.app.metadataCache.fileToLinktext(file, from.path));
    }
    return names;
  }

  // ===== Deleting =====

  private async deletePage(file: TFile) {
    const note = await this.readNote(file);
    const ref = parsePageRef(note.fm.neato);
    if (!ref) {
      new Notice("This note isn't on Neato.");
      return;
    }
    const go = await ask(this.app, "Delete from Neato", (el) => {
      el.createEl("p", { text: `Delete ${ref.page} from ${ref.site}? This can't be undone. Your note stays here.` });
    }, [{ label: "Delete", value: true, warning: true }]);
    if (!go) return;

    const existing = await this.api.page(ref.site, ref.page);
    if (existing) await this.api.deletePage(ref.site, ref.page);
    await this.updateNote(file, (fm) => {
      delete fm.neato;
      delete fm.neato_url;
      delete fm.neato_sync;
      fm.status = "draft";
    });

    // It stays on the web until the site is published again.
    const progress = new Notice("Taking it off your site…", 0);
    let result: PublishResult;
    try {
      result = await this.waitForPublish(ref.site, await this.api.publishSite(ref.site));
    } catch (error) {
      throw new Error(`the page is deleted, but your site still has to be published on Neato to take it off the web (${errorMessage(error)})`);
    } finally {
      progress.hide();
    }
    new Notice(
      result === "success" ? "🗑️ Deleted from Neato." : "Deleted, but it stays on the web until your site is published on Neato.",
      result === "success" ? undefined : 12000
    );
  }

  // ===== Mastodon =====

  private async tootNote(file: TFile) {
    if (!this.mastodon.isConfigured) {
      new Notice("Fill in your Mastodon server and access token in the plugin settings first.");
      return;
    }
    const note = await this.readNote(file);
    const ref = parsePageRef(note.fm.neato);
    const toot = textValue(note.fm.mastodon).trim();
    if (/^https?:\/\//.test(toot)) {
      new Notice(`Already on Mastodon: ${toot}`);
      return;
    }
    const page = ref ? await this.api.page(ref.site, ref.page) : null;
    if (!page || (page.status !== "live" && page.status !== "edited")) {
      new Notice("Publish this note to Neato first.");
      return;
    }
    if (page.front_matter.fediverse === true) {
      new Notice("Neato's Fediverse Power-Up is set to share this post, so posting it here would share it twice.", 8000);
      return;
    }
    await this.offerToot(file, note, page);
  }

  /** Not already shared or skipped, and not older than the cutoff. */
  private mayToot(fm: FrontMatter): boolean {
    if (textValue(fm.mastodon).trim()) return false;
    const since = this.settings.mastodonSince;
    const day = this.dateOf(fm).slice(0, 10);
    return !since || !day || day >= since;
  }

  private shouldOfferToot(fm: FrontMatter, page: NeatoFullPage): boolean {
    return (
      this.settings.mastodonMode === "own" &&
      this.mastodon.isConfigured &&
      !this.isPage(fm) &&
      page.front_matter.fediverse !== true && // Neato is sharing this one
      this.mayToot(fm)
    );
  }

  /** Shows the toot to edit. The toot's link is saved in the note and on the page as mastodon:. */
  private async offerToot(file: TFile, note: Note, page: NeatoFullPage) {
    const draft = await this.draftToot(file, note, page);
    const result = await new Promise<MastodonModalResult>((resolve) => {
      new MastodonPostModal(this.app, this.mastodon, draft, resolve).open();
    });
    if (result === null) return;
    if (result === "skip") {
      await this.updateNote(file, (fm) => (fm.mastodon = "skip"));
      return;
    }
    await this.saveToot(file, page, result.url);
  }

  /** Posts the toot as it is, for a status that was already approved. */
  private async sendToot(file: TFile, note: Note, page: NeatoFullPage) {
    let url: string;
    try {
      url = await this.mastodon.post(await this.draftToot(file, note, page), `${page.page}-${Date.now()}`);
    } catch (error) {
      console.error("Neato Publisher: couldn't post the status to Mastodon", error);
      new Notice(`❌ It's on Neato, but Mastodon failed: ${errorMessage(error)}. Use "Post this note to Mastodon" to try again.`, 10000);
      return;
    }
    await this.saveToot(file, page, url);
  }

  private async draftToot(file: TFile, note: Note, page: NeatoFullPage): Promise<TootDraft> {
    const { text: body } = this.resolveLinks(note.body, file, true);
    return {
      text: await this.mastodon.renderToot({
        title: textValue(note.fm.title),
        link: page.url ?? "",
        body,
        tags: publishedTags(note.fm.tags, this.settings.skipNestedTags),
      }),
      images: this.mastodon.findImages(body),
      visibility: this.settings.mastodonVisibility,
    };
  }

  private async saveToot(file: TFile, page: NeatoFullPage, url: string) {
    const site = parsePageRef((await this.readNote(file)).fm.neato)?.site ?? this.settings.site;
    await this.updateNote(file, (fm) => (fm.mastodon = url));
    try {
      const now = await this.api.page(site, page.page);
      if (!now) throw new Error("The page isn't on Neato any more.");
      const saved = await this.api.changePage(site, page.page, {
        front_matter: { mastodon: url },
        hash: now.hash,
        publish: true,
      });
      // If someone changed the page meanwhile, keep the old fingerprint so the next update still warns.
      if (fingerprint(now) === fingerprint(page)) await this.remember(file, site, saved.page);
      new Notice("🐘 Posted to Mastodon.");
    } catch (error) {
      console.error("Neato Publisher: couldn't add the toot's link to the page", error);
      new Notice("🐘 Posted to Mastodon, but its link couldn't be added to the page. Publish the note again to add it.", 10000);
    }
  }

  // ===== The note =====

  async readNote(file: TFile): Promise<Note> {
    // Read what's on screen, not what was last saved to disk.
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (view?.file === file) await view.save();

    const { yaml, body } = splitNote(await this.app.vault.read(file));
    let fm: unknown = null;
    if (yaml) {
      try {
        fm = parseYaml(yaml);
      } catch {
        throw new Error("the properties at the top of this note have a mistake in them");
      }
    }
    return { fm: fm && typeof fm === "object" && !Array.isArray(fm) ? (fm as FrontMatter) : {}, body };
  }

  async updateNote(file: TFile, change: (fm: FrontMatter) => void) {
    try {
      await this.app.fileManager.processFrontMatter(file, change);
    } catch {
      // On iOS, processFrontMatter can fail when Obsidian's cache isn't available.
      await this.app.vault.process(file, (content) => {
        const { yaml, body } = splitNote(content);
        const fm = ((yaml && parseYaml(yaml)) || {}) as FrontMatter;
        change(fm);
        return `---\n${stringifyYaml(fm).trim()}\n---\n${body}\n`;
      });
    }
  }

  async remember(file: TFile, site: string, page: NeatoFullPage) {
    await this.updateNote(file, (fm) => {
      fm.neato = `${site}/${page.page}`;
      if (page.address) this.rememberAddress(fm, tidyPath(page.address));
      delete fm.neato_url; // from before 0.1.1
      fm.neato_sync = fingerprint(page);
    });
    const domain = page.url ? new URL(page.url).origin : "";
    if (domain && site === this.settings.site && domain !== this.settings.siteUrl) {
      this.settings.siteUrl = domain;
      await this.saveSettings();
    }
  }

  /** planned has the addresses notes are about to get, by note path. */
  resolveLinks(body: string, file: TFile, fullUrls: boolean, planned?: Map<string, string>) {
    return resolveBody(body, (name): LinkTarget => {
      const target = this.app.metadataCache.getFirstLinkpathDest(name, file.path);
      const fm = target ? this.app.metadataCache.getFileCache(target)?.frontmatter : undefined;
      if (!target || !fm) return null;
      const soon = planned?.get(target.path);
      if (soon) return { url: soon };
      const status = textValue(fm.status).toLowerCase();
      const path = this.pathOf(fm);
      if (path && status !== "draft" && parsePageRef(fm.neato)?.site === this.settings.site) {
        // Links within the site leave out the domain, so they survive a domain change.
        return { url: fullUrls ? this.domainOf(this.settings.site) + path : path };
      }
      return status === "published" ? { missing: true } : null;
    });
  }

  private frontMatter(fm: FrontMatter): FrontMatter {
    return buildFrontMatter(fm, publishedTags(fm.tags, this.settings.skipNestedTags));
  }

  statusOf(note: Note): string {
    return textValue(note.fm.status).trim().toLowerCase();
  }

  /** Where a page belongs when its note's tag has a folder of its own and the page isn't in it yet. */
  separateSpot(fm: FrontMatter, page: string, address: string | null): string | null {
    const folder = this.separateFolder(fm);
    if (!folder || !address || page.startsWith(`${folder}/`)) return null;
    return `${folder}${tidyPath(address).replace(/\/+$/, "")}.md`;
  }

  /**
   * Moves a page's file to another folder and keeps its address. The old file only goes once the
   * new one is there and has the same address, so stopping part way never loses a page.
   */
  async movePage(site: string, page: NeatoFullPage, spot: string, taken: boolean): Promise<NeatoFullPage> {
    if (taken && (await this.api.page(site, spot))?.content !== page.content) {
      throw new Error(`there's already a different page at ${spot}`);
    }
    if (!page.content) throw new Error("Neato didn't send the whole page, so it wasn't moved");
    await this.api.saveFile(site, `content/${spot}`, page.content);
    let copy = await this.api.page(site, spot);
    const address = tidyPath(page.address ?? "");
    if (copy && tidyPath(copy.address ?? "") !== address) {
      copy = (await this.api.changePage(site, spot, { front_matter: { location: address }, hash: copy.hash })).page;
    }
    if (!copy || copy.body.trim() !== page.body.trim() || tidyPath(copy.address ?? "") !== address) {
      throw new Error(`it couldn't be moved to ${spot}. The old page is still there`);
    }
    await this.api.deletePage(site, page.page);
    return copy;
  }

  /** The folder on Neato for posts with the tag from the settings, or "" for the blog's. */
  separateFolder(fm: FrontMatter): string {
    const tag = this.settings.separateTag.trim().replace(/^#/, "").toLowerCase();
    const folder = this.settings.separateFolder.trim().split("/").map((part) => slugify(part)).filter(Boolean).join("/");
    return tag && !this.isPage(fm) && publishedTags(fm.tags, false).some((t) => t.toLowerCase() === tag) ? folder : "";
  }

  private isPage(fm: FrontMatter): boolean {
    return textValue(fm.type).trim().toLowerCase() === "page";
  }

  /** The note's date the way Neato writes it, in this device's time. */
  dateOf(fm: FrontMatter): string {
    // Obsidian treats Date and date as the same property, so a note can have either.
    const key = "date" in fm ? "date" : Object.keys(fm).find((k) => k.toLowerCase() === "date") ?? "date";
    const text = textValue(fm[key]).trim().replace(/\s+/g, " ");
    if (!text) return "";
    const date = moment(text, [moment.ISO_8601, "YYYY-MM-DD H:mm", "YYYY-MM-DD H:mm:ss", "YYYY-MM-DD h:mm A"], true);
    if (!date.isValid()) throw new Error(`"${text}" isn't a date Neato can read. Try 2026-12-27 or 2026-12-27 09:00`);
    return date.format(text.length <= 10 ? "YYYY-MM-DD" : "YYYY-MM-DD HH:mm:ss");
  }

  /** When a post with a future date goes up, in words, or null if it's up now. */
  private scheduledFor(fm: FrontMatter): string | null {
    for (const value of [textValue(fm.publish), this.dateOf(fm)]) {
      const date = moment(value, [moment.ISO_8601, "YYYY-MM-DD H:mm", "YYYY-MM-DD H:mm:ss"], true);
      if (date.isValid() && date.isAfter(moment())) return date.format("MMMM D [at] h:mm A");
    }
    return null;
  }

  private addressFor(fm: FrontMatter, title: string, date: string, isPage: boolean): string {
    const own = textValue(fm.address).trim();
    if (own.startsWith("/")) return own;
    const location = locationOf(fm);
    if (location) return location;
    const slug = textValue(fm.slug).trim() || slugify(title, this.settings.slugWordCount);
    if (!slug) return "";
    if (isPage) return textValue(fm.slug).trim() ? fillAddress("/{slug}/", slug, date) : "";
    const format = this.settings.addressFormat.trim();
    return format && date ? fillAddress(format, slug, date) : "";
  }

  /** The address a note would get as a new page, or null when that's up to Neato. */
  plannedPath(note: Note): string | null {
    const title = textValue(note.fm.title).trim() || this.untitledName(note.body);
    const path = this.addressFor(note.fm, title, this.dateOf(note.fm), this.isPage(note.fm));
    return path ? tidyPath(path) : null;
  }

  slugOf(note: Note): string {
    const title = textValue(note.fm.title).trim() || this.untitledName(note.body);
    return textValue(note.fm.slug).trim() || slugify(title, this.settings.slugWordCount);
  }

  private untitledName(body: string): string {
    return firstWords(body, this.settings.slugWordCount || 5);
  }
}
