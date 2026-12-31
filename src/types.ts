export type MastodonVisibility = "public" | "unlisted" | "private";

// own = the plugin's window, neato = Neato's Fediverse Power-Up, off = neither
export type MastodonMode = "own" | "neato" | "off";

export interface SiteChoice {
  site: string;
  name: string;
}

export interface NeatoSettings {
  apiKey: string;
  site: string;
  siteUrl: string; // the site's domain, as Neato last gave it: https://example.com
  sites: SiteChoice[]; // filled in by the Check button, for the site list
  addressFormat: string; // blank lets Neato make the address from the title
  slugWordCount: number; // words from the title (or text) in {slug}; 0 uses the whole title
  skipNestedTags: boolean;
  separateTag: string; // posts with this tag go in separateFolder instead of the blog
  separateFolder: string;
  renameNotes: boolean; // to 2026-12-27_the-slug.md
  renamePages: boolean; // pages too
  organizeNotes: boolean; // into organizeFolder/yyyy/mm
  organizeFolder: string;
  uploadPhotos: boolean; // without asking first
  deletePhotos: boolean; // from the vault, once they're on Neato
  mastodonMode: MastodonMode;
  mastodonInstance: string;
  mastodonToken: string;
  mastodonVisibility: MastodonVisibility;
  mastodonTitledTemplate: string;
  mastodonUntitledTemplate: string;
  // YYYY-MM-DD. Posts dated earlier are never offered or shared automatically.
  mastodonSince: string;
}

export const DEFAULT_SETTINGS: NeatoSettings = {
  apiKey: "",
  site: "",
  siteUrl: "",
  sites: [],
  addressFormat: "",
  slugWordCount: 5,
  skipNestedTags: false,
  separateTag: "",
  separateFolder: "",
  renameNotes: false,
  renamePages: false,
  organizeNotes: false,
  organizeFolder: "",
  uploadPhotos: false,
  deletePhotos: false,
  mastodonMode: "off",
  mastodonInstance: "",
  mastodonToken: "",
  mastodonVisibility: "public",
  mastodonTitledTemplate: "{{title}} - {{link}}",
  mastodonUntitledTemplate: "{{content}}\n\n{{link}}",
  mastodonSince: "",
};
