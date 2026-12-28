// Finds the page on Neato that a note already belongs to, e.g. one from Neato's weblog.lol import.

import { NeatoPage } from "./neatoapi";
import { tidyPath } from "./notetext";

export class PageIndex {
  readonly byId = new Map<string, NeatoPage>();
  /** File names in use, without folders or .md. */
  readonly names = new Set<string>();
  private byPath = new Map<string, NeatoPage>();
  private byName = new Map<string, NeatoPage[]>(); // last part of the address
  private byTitle = new Map<string, NeatoPage[]>();

  /** dayOf turns Neato's timestamp into YYYY-MM-DD. */
  constructor(pages: NeatoPage[], private dayOf: (created: number) => string) {
    for (const page of pages) {
      this.names.add(fileName(page.page));
      if (page.redirect) continue;
      this.byId.set(page.page, page);
      if (page.address) {
        const path = tidyPath(page.address);
        this.byPath.set(path.toLowerCase(), page);
        push(this.byName, lastPart(path), page);
      }
      if (page.title?.trim()) push(this.byTitle, page.title.trim().toLowerCase(), page);
    }
  }

  /** The page at this address, or one with the same slug from the same day. */
  find(path: string | null, slug: string, day: string): NeatoPage | null {
    const exact = path ? this.byPath.get(path.toLowerCase()) : undefined;
    if (exact) return exact;
    if (!slug || !day) return null;
    return this.byName.get(slug.toLowerCase())?.find((page) => this.day(page) === day) ?? null;
  }

  /** A looser guess for when someone is there to confirm it: same slug or title, unless the days differ. */
  guess(slug: string, title: string, day: string): NeatoPage | null {
    const possible = (page: NeatoPage) => {
      const theirs = this.day(page);
      return !theirs || !day || theirs === day;
    };
    return (
      (slug ? this.byName.get(slug.toLowerCase())?.find(possible) : undefined) ??
      (title ? this.byTitle.get(title.toLowerCase())?.find(possible) : undefined) ??
      null
    );
  }

  // A date in the address counts first: short posts often share a slug across different days.
  private day(page: NeatoPage): string {
    const inPath = (page.address ?? "").match(/\/(\d{4})\/(\d{2})\/(\d{2})\//);
    if (inPath) return inPath.slice(1).join("-");
    return page.created ? this.dayOf(page.created) : "";
  }
}

export function fileName(page: string): string {
  return (page.split("/").pop() ?? "").replace(/\.md$/i, "").toLowerCase();
}

function push(map: Map<string, NeatoPage[]>, key: string, page: NeatoPage) {
  const list = map.get(key);
  if (list) list.push(page);
  else map.set(key, [page]);
}

function lastPart(path: string): string {
  return path.split("/").filter(Boolean).pop()?.toLowerCase() ?? "";
}
