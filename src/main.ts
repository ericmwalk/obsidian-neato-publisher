import { Notice, Plugin, TFile } from "obsidian";
import { BulkPublisher } from "./bulk";
import { NeatoApi } from "./neatoapi";
import { Publisher, StatusOptions } from "./publisher";
import { NeatoSettingTab } from "./settingstab";
import { DEFAULT_SETTINGS, NeatoSettings } from "./types";

export default class NeatoPublisherPlugin extends Plugin {
  settings!: NeatoSettings;
  api!: NeatoApi;
  publisher!: Publisher;

  /** What OMG.lol Publisher uses to put a status on Neato too. Keep it working for older versions of that plugin. */
  readonly statuses = {
    /** Why it can't publish right now, or null when it can. */
    problem: () => (this.settings.apiKey && this.settings.site ? null : "Add your Neato API key and pick a site in Neato Publisher's settings."),
    /** Whether statuses can go to Mastodon from here. */
    sharesToMastodon: () =>
      this.settings.mastodonMode === "neato" || (this.settings.mastodonMode === "own" && this.publisher.mastodon.isConfigured),
    publish: (file: TFile, options: StatusOptions) => this.publisher.publishStatus(file, options),
  };

  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, (await this.loadData()) as Partial<NeatoSettings> | null);
    this.api = new NeatoApi(this.settings);
    this.publisher = new Publisher(this.app, this.settings, this.api, () => this.saveSettings());

    this.addRibbonIcon("rocket", "Publish to Neato", () => {
      const file = this.activeNote();
      if (file) void this.publisher.publish(file);
      else new Notice("Open a note first.");
    });

    this.addNoteCommand("publish", "Publish or update this note", () => true, (file) => this.publisher.publish(file));
    this.addNoteCommand("pull", "Get this note's changes from Neato", (file) => this.publisher.isOnNeato(file) || this.publisher.isTemplate(file), (file) =>
      this.publisher.pull(file)
    );
    this.addNoteCommand("delete", "Delete this note's page from Neato", (file) => this.publisher.isOnNeato(file), (file) =>
      this.publisher.delete(file)
    );
    this.addNoteCommand("post-to-mastodon", "Post this note to Mastodon", (file) => this.publisher.isOnNeato(file), (file) =>
      this.publisher.toot(file)
    );
    this.addNoteCommand("upload-photos", "Upload this note's photos to Neato", () => true, (file) => this.publisher.uploadPhotos(file));
    this.addNoteCommand("open", "Open this note's page on the web", (file) => this.publisher.urlFor(file) !== null, (file) => {
      window.open(this.publisher.urlFor(file) ?? "");
    });

    const bulk = new BulkPublisher(this.app, this.settings, this.api, this.publisher);
    this.addCommand({ id: "publish-folder", name: "Publish a folder", callback: () => void bulk.run() });

    this.addSettingTab(new NeatoSettingTab(this.app, this));
  }

  /** Settings changed on another device and synced here while Obsidian was open. */
  async onExternalSettingsChange() {
    // Everything holds on to the same settings object, so it's filled in again, not replaced.
    Object.assign(this.settings, DEFAULT_SETTINGS, (await this.loadData()) as Partial<NeatoSettings> | null);
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }

  private activeNote(): TFile | null {
    const file = this.app.workspace.getActiveFile();
    return file?.extension === "md" ? file : null;
  }

  /** A command that only shows up when there's a note it can work on. */
  private addNoteCommand(id: string, name: string, usable: (file: TFile) => boolean, run: (file: TFile) => Promise<void> | void) {
    this.addCommand({
      id,
      name,
      checkCallback: (checking) => {
        const file = this.activeNote();
        if (!file || !usable(file)) return false;
        if (!checking) void run(file);
        return true;
      },
    });
  }
}
