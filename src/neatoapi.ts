// The parts of the Neato API this plugin uses. Docs: https://neato.pub/api

import { requestUrl } from "obsidian";
import { NeatoSettings } from "./types";

const API = "https://neato.pub/api";

export type FrontMatter = Record<string, unknown>;

export interface NeatoPage {
  page: string; // its path inside content, like blog/2026-12-15-hello.md
  title: string | null;
  address: string | null;
  url: string | null;
  type: string;
  status: "draft" | "not_published" | "edited" | "live";
  redirect: string | null;
  created?: number;
}

export interface NeatoFullPage extends NeatoPage {
  front_matter: FrontMatter;
  body: string;
  content: string; // the whole file
  hash: string;
}

export interface NeatoLine {
  line: number;
  status: "queued" | "running" | "success" | "failed" | "canceled";
}

export interface NeatoKey {
  level: string;
  level_name: string;
}

export interface NeatoSite {
  site: string;
  name: string;
  timezone?: string;
}

export interface NewPage {
  type: string;
  title: string;
  body: string;
  front_matter: FrontMatter;
  draft: boolean;
  publish: boolean;
  address?: string;
}

export interface PageChanges {
  title?: string;
  body?: string;
  front_matter?: FrontMatter; // null takes a value out
  draft?: boolean;
  hash?: string;
  publish?: boolean;
}

export interface SavedPage {
  page: NeatoFullPage;
  line?: NeatoLine;
}

export interface NeatoTemplate {
  template: string; // post.html
  content: string;
  hash: string;
}

export interface NeatoFile {
  content: string;
  hash: string;
}

export class NeatoError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export class NoBlogError extends NeatoError {
  constructor(status: number) {
    super("This site can't take blog posts yet. On Neato, open the site's Power-Ups page, turn on Blog, then try again.", status);
  }
}

export class NeatoApi {
  constructor(private settings: NeatoSettings) {}

  async key(): Promise<NeatoKey> {
    return (await this.request<{ key: NeatoKey }>("GET", "/key")).key;
  }

  async sites(): Promise<NeatoSite[]> {
    return (await this.request<{ sites: NeatoSite[] }>("GET", "/sites")).sites;
  }

  async site(site: string): Promise<NeatoSite> {
    return (await this.request<{ site: NeatoSite }>("GET", `/sites/${encodeURIComponent(site)}`)).site;
  }

  async pages(site: string): Promise<NeatoPage[]> {
    return (await this.request<{ pages: NeatoPage[] }>("GET", `/sites/${encodeURIComponent(site)}/pages`)).pages;
  }

  /** The page, or null when it isn't on Neato (any more). */
  async page(site: string, page: string): Promise<NeatoFullPage | null> {
    try {
      return (await this.request<{ page: NeatoFullPage }>("GET", pagePath(site, page))).page;
    } catch (error) {
      if (error instanceof NeatoError && error.status === 404) return null;
      throw error;
    }
  }

  createPage(site: string, page: NewPage): Promise<SavedPage> {
    return this.request("POST", `/sites/${encodeURIComponent(site)}/pages`, page);
  }

  changePage(site: string, page: string, changes: PageChanges): Promise<SavedPage> {
    return this.request("PATCH", pagePath(site, page), changes);
  }

  async deletePage(site: string, page: string): Promise<void> {
    await this.request("DELETE", pagePath(site, page));
  }

  /** The template, or null when the site doesn't have it. */
  async template(site: string, name: string): Promise<NeatoTemplate | null> {
    try {
      return (await this.request<{ template: NeatoTemplate }>("GET", templatePath(site, name))).template;
    } catch (error) {
      if (error instanceof NeatoError && error.status === 404) return null;
      throw error;
    }
  }

  async createTemplate(site: string, name: string, content: string): Promise<{ template: string }> {
    return (await this.request<{ template: { template: string } }>(
      "POST", `/sites/${encodeURIComponent(site)}/templates`, { name, content }
    )).template;
  }

  async saveTemplate(site: string, name: string, content: string, hash: string): Promise<void> {
    await this.request("PUT", templatePath(site, name), { content, hash });
  }

  /** A text file on the site, or null when it isn't there. */
  async file(site: string, path: string): Promise<NeatoFile | null> {
    try {
      return (await this.request<{ file: NeatoFile }>("GET", filePath(site, path))).file;
    } catch (error) {
      if (error instanceof NeatoError && error.status === 404) return null;
      throw error;
    }
  }

  async saveFile(site: string, path: string, content: string, hash?: string): Promise<void> {
    await this.request("PUT", filePath(site, path), { content, ...(hash ? { hash } : {}) });
  }

  async deleteFile(site: string, path: string): Promise<void> {
    await this.request("DELETE", filePath(site, path));
  }

  /** Uploads a photo to the site's Media and gives its web address. */
  async uploadPhoto(site: string, name: string, type: string, data: ArrayBuffer): Promise<string> {
    const path = `/sites/${encodeURIComponent(site)}/media?name=${encodeURIComponent(name)}`;
    return (await this.request<{ media: { url: string } }>("POST", path, data, type)).media.url;
  }

  async publishSite(site: string): Promise<NeatoLine> {
    return (await this.request<{ line: NeatoLine }>("POST", `/sites/${encodeURIComponent(site)}/builds`, { publish: true })).line;
  }

  async line(site: string, line: number): Promise<NeatoLine> {
    return (await this.request<{ line: NeatoLine }>("GET", `/sites/${encodeURIComponent(site)}/line/${line}`)).line;
  }

  private async request<T>(method: string, path: string, body?: unknown, type?: string): Promise<T> {
    const key = this.settings.apiKey.trim();
    if (!key) throw new NeatoError("Add your Neato API key in the plugin settings first.", 0);

    const resp = await requestUrl({
      url: `${API}${path}`,
      method,
      headers: { Authorization: `Bearer ${key}` },
      ...(body === undefined ? {} : {
        contentType: type ?? "application/json",
        body: type ? (body as ArrayBuffer) : JSON.stringify(body), // a type means it's a file
      }),
      throw: false,
    });

    let json: { error?: unknown } | null = null;
    try {
      json = resp.json;
    } catch {
      // not JSON: handled below
    }
    if (resp.status >= 400 || !json) {
      const said = typeof json?.error === "string" ? json.error : "";
      if (/content type called blog/i.test(said)) throw new NoBlogError(resp.status);
      throw new NeatoError(said || `Neato answered with an error (${resp.status}).`, resp.status);
    }
    return json as unknown as T;
  }
}

function filePath(site: string, path: string): string {
  return `/sites/${encodeURIComponent(site)}/files/${path.split("/").map(encodeURIComponent).join("/")}`;
}

function templatePath(site: string, name: string): string {
  return `/sites/${encodeURIComponent(site)}/templates/${name.split("/").map(encodeURIComponent).join("/")}`;
}

// Slashes in a page's path go into the URL as they are.
function pagePath(site: string, page: string): string {
  return `/sites/${encodeURIComponent(site)}/pages/${page.split("/").map(encodeURIComponent).join("/")}`;
}
