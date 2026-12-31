import { App, normalizePath, Notice, PluginSettingTab, Setting } from "obsidian";
import { pickFolder } from "./bulk";
import { errorMessage } from "./errors";
import type NeatoPublisherPlugin from "./main";
import { MastodonMode, MastodonVisibility, NeatoSettings } from "./types";

export class NeatoSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: NeatoPublisherPlugin) {
    super(app, plugin);
  }

  /** Shows the settings again after one that adds or hides others, without losing your place. */
  private redraw() {
    // Which of these scrolls depends on the device.
    const places: [HTMLElement, number][] = [];
    for (let el: HTMLElement | null = this.containerEl; el; el = el.parentElement) {
      if (el.scrollTop > 0) places.push([el, el.scrollTop]);
    }
    this.display();
    for (const [el, top] of places) el.scrollTop = top;
  }

  display(): void {
    const { containerEl } = this;
    const { settings } = this.plugin;
    containerEl.empty();

    this.secret(containerEl, "API key", "Make one at neato.pub/keys. Content is the right level for this plugin. Only sending Power-Ups needs Full access.", "neato_...", "apiKey")
      .addButton((button) =>
        button.setButtonText("Check").onClick(async () => {
          button.setDisabled(true);
          try {
            await this.checkKey();
          } catch (error) {
            new Notice(`❌ ${errorMessage(error)}`, 8000);
          }
          this.redraw();
        })
      );

    const site = new Setting(containerEl).setName("Site");
    if (settings.sites.length === 0) {
      site.setDesc("Add your key and choose Check to see your sites.");
    } else {
      site.setDesc("Where your notes go").addDropdown((dropdown) => {
        if (!settings.site) dropdown.addOption("", "Pick a site");
        for (const s of settings.sites) dropdown.addOption(s.site, s.name && s.name !== s.site ? `${s.name} (${s.site})` : s.site);
        dropdown.setValue(settings.site).onChange(async (value) => {
          settings.siteUrl = ""; // the next publish fills it in
          await this.save("site", value);
        });
      });
    }

    this.text(
      containerEl, "Post address",
      "Leave it blank and Neato makes one from the title. Or set your own with {slug}, {year}, {month} and {day}. Only new posts use it.",
      "/blog/{slug}/", "addressFormat"
    );

    new Setting(containerEl)
      .setName("Words in {slug}")
      .setDesc("How many words of the title to use, or of the text when there's no title. 0 uses the whole title. A slug property in the note always wins.")
      .addText((text) =>
        text.setPlaceholder("5").setValue(String(settings.slugWordCount)).onChange(async (value) => {
          if (/^\d{1,2}$/.test(value.trim())) await this.save("slugWordCount", Number(value));
        })
      );

    new Setting(containerEl)
      .setName("Keep nested tags in Obsidian")
      .setDesc("Tags like Dogs/Lainey stay in your notes and aren't sent to Neato")
      .addToggle((toggle) => toggle.setValue(settings.skipNestedTags).onChange((value) => this.save("skipNestedTags", value)));

    new Setting(containerEl).setName("Posts outside your blog").setHeading();

    this.text(
      containerEl, "Tag",
      "Posts with this tag go in a folder of their own on Neato, so they stay out of your post lists and feed. Their addresses don't change. Only new posts use it.",
      "Status", "separateTag"
    );
    this.text(containerEl, "Folder on Neato", "Both have to be filled in", "status", "separateFolder");

    new Setting(containerEl).setName("Your notes").setHeading();

    new Setting(containerEl)
      .setName("Rename notes after publishing")
      .setDesc("Uses the date and the end of the post's address, like 2026-12-27_my-first-post")
      .addToggle((toggle) =>
        toggle.setValue(settings.renameNotes).onChange(async (value) => {
          await this.save("renameNotes", value);
          this.redraw();
        })
      );

    if (settings.renameNotes) {
      new Setting(containerEl)
        .setName("Rename pages too")
        .setDesc("Notes with type: page")
        .addToggle((toggle) => toggle.setValue(settings.renamePages).onChange((value) => this.save("renamePages", value)));
    }

    new Setting(containerEl)
      .setName("Move posts into folders by date")
      .setDesc("Puts each post in a yyyy/mm folder after publishing. Pages stay where they are.")
      .addToggle((toggle) =>
        toggle.setValue(settings.organizeNotes).onChange(async (value) => {
          await this.save("organizeNotes", value);
          this.redraw();
        })
      );

    if (settings.organizeNotes) {
      new Setting(containerEl)
        .setName("Folder for posts")
        .setDesc("The yyyy/mm folders go in here. Posts aren't moved while this is blank.")
        .addText((text) =>
          text.setPlaceholder("Blog/posts").setValue(settings.organizeFolder).onChange((value) =>
            this.save("organizeFolder", value.trim() ? normalizePath(value.trim()) : "")
          )
        )
        .addButton((button) =>
          button.setButtonText("Choose").onClick(async () => {
            const folder = await pickFolder(this.app, "Pick the folder your posts go in");
            if (!folder) return;
            await this.save("organizeFolder", folder.path);
            this.redraw();
          })
        );
    }

    new Setting(containerEl).setName("Photos").setHeading();

    new Setting(containerEl)
      .setName("Upload photos without asking")
      .setDesc("Publishing a note uploads the photos that are only in your vault and swaps in their links. When this is off, you're asked first.")
      .addToggle((toggle) => toggle.setValue(settings.uploadPhotos).onChange((value) => this.save("uploadPhotos", value)));

    new Setting(containerEl)
      .setName("Delete photos from your vault after uploading")
      .setDesc("They go where Obsidian puts your deleted files. Photos that other notes use are kept.")
      .addToggle((toggle) => toggle.setValue(settings.deletePhotos).onChange((value) => this.save("deletePhotos", value)));

    new Setting(containerEl).setName("Mastodon").setHeading();

    new Setting(containerEl)
      .setName("Share new posts with")
      .setDesc(
        settings.mastodonMode === "neato"
          ? "Neato shares new posts by itself. Turn on and connect the Fediverse Power-Up on your site first."
          : settings.mastodonMode === "own"
            ? "Once a post is live, a window lets you edit the toot and pick its photos."
            : "New posts aren't shared."
      )
      .addDropdown((dropdown) =>
        dropdown
          .addOptions({ off: "Nothing", own: "This plugin", neato: "Neato's Fediverse Power-Up" })
          .setValue(settings.mastodonMode)
          .onChange(async (value) => {
            settings.mastodonMode = value as MastodonMode;
            // Without a cutoff, editing any old post would offer to share it.
            if (value !== "off" && !settings.mastodonSince) settings.mastodonSince = window.moment().format("YYYY-MM-DD");
            await this.plugin.saveSettings();
            this.redraw();
          })
      );

    if (settings.mastodonMode === "off") return;

    new Setting(containerEl)
      .setName("Only for posts dated on or after")
      .setDesc("YYYY-MM-DD. Older posts are left alone when you publish them.")
      .addText((text) =>
        text.setPlaceholder("2026-12-27").setValue(settings.mastodonSince).onChange(async (value) => {
          const day = value.trim();
          if (day === "" || /^\d{4}-\d{2}-\d{2}$/.test(day)) await this.save("mastodonSince", day);
        })
      );

    if (settings.mastodonMode !== "own") return;

    this.text(containerEl, "Server", "Your Mastodon server", "social.lol", "mastodonInstance");
    this.secret(
      containerEl, "Access token",
      "In Mastodon, go to Preferences → Development → New application, give it profile, write:statuses and write:media, then copy \"Your access token\" here.",
      "Token", "mastodonToken"
    ).addButton((button) =>
      button.setButtonText("Check").onClick(async () => {
        const { mastodon } = this.plugin.publisher;
        if (!mastodon.isConfigured) {
          new Notice("Fill in the server and access token first.");
          return;
        }
        button.setDisabled(true);
        try {
          new Notice(`✅ Connected as ${await mastodon.verify()}`);
        } catch (error) {
          new Notice(`❌ ${errorMessage(error)}`, 8000);
        }
        button.setDisabled(false);
      })
    );

    new Setting(containerEl)
      .setName("Default visibility")
      .setDesc("You can change it for each post")
      .addDropdown((dropdown) =>
        dropdown
          .addOptions({ public: "Public", unlisted: "Unlisted", private: "Followers only" })
          .setValue(settings.mastodonVisibility)
          .onChange((value) => this.save("mastodonVisibility", value as MastodonVisibility))
      );

    const tokens = "You can use {{title}}, {{link}}, {{content}}, {{summary}} (first paragraph), {{tags}} and {{hashtags}}.";
    this.area(containerEl, "Posts with a title", tokens, "{{title}} - {{link}}", "mastodonTitledTemplate");
    this.area(containerEl, "Posts without a title", tokens, "{{content}}\n\n{{link}}", "mastodonUntitledTemplate");
  }

  /** Checks the key, loads the site list, and points out anything that would trip up publishing. */
  private async checkKey() {
    const { api, settings } = this.plugin;
    const key = await api.key();
    settings.sites = (await api.sites()).map(({ site, name }) => ({ site, name }));
    if (!settings.sites.some((s) => s.site === settings.site)) {
      settings.site = settings.sites.length === 1 ? settings.sites[0].site : "";
      settings.siteUrl = "";
    }
    await this.plugin.saveSettings();

    if (key.level === "read") {
      new Notice("This key is Read only, so it can't publish. Make a Content key instead.", 10000);
      return;
    }
    new Notice(settings.sites.length > 0 ? `✅ Connected (${key.level_name} key)` : "This key has no sites. Make one on neato.pub first.");

    if (!settings.site) return;
    const zone = (await api.site(settings.site)).timezone;
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (zone && here && zone !== here) {
      new Notice(`Your site's time zone is ${zone}, but this device uses ${here}. Post times could be off until you change it in your site's settings on Neato.`, 15000);
    }
  }

  private async save<K extends keyof NeatoSettings>(key: K, value: NeatoSettings[K]) {
    this.plugin.settings[key] = value;
    await this.plugin.saveSettings();
  }

  private text(el: HTMLElement, name: string, desc: string, placeholder: string, key: "addressFormat" | "mastodonInstance" | "separateTag" | "separateFolder"): Setting {
    return new Setting(el).setName(name).setDesc(desc).addText((text) =>
      text.setPlaceholder(placeholder).setValue(this.plugin.settings[key]).onChange((value) => this.save(key, value.trim()))
    );
  }

  private area(
    el: HTMLElement, name: string, desc: string, placeholder: string,
    key: "mastodonTitledTemplate" | "mastodonUntitledTemplate"
  ) {
    new Setting(el).setName(name).setDesc(desc).addTextArea((text) => {
      text.setPlaceholder(placeholder).setValue(this.plugin.settings[key]).onChange((value) => this.save(key, value));
      text.inputEl.rows = 3;
    });
  }

  /** A hidden text field with an eye button to show it. */
  private secret(el: HTMLElement, name: string, desc: string, placeholder: string, key: "apiKey" | "mastodonToken"): Setting {
    const setting = new Setting(el).setName(name).setDesc(desc);
    let input: HTMLInputElement;
    setting.addText((text) => {
      input = text.inputEl;
      input.type = "password";
      text.setPlaceholder(placeholder).setValue(this.plugin.settings[key]).onChange((value) => this.save(key, value.trim()));
    });
    return setting.addExtraButton((button) =>
      button.setIcon("eye").setTooltip("Show or hide").onClick(() => {
        const show = input.type === "password";
        input.type = show ? "text" : "password";
        button.setIcon(show ? "eye-off" : "eye");
      })
    );
  }
}
