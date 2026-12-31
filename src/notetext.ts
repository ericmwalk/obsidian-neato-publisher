// Turning a note into what Neato gets. Nothing here touches the vault or the network.

import { textValue } from "./values";

type FrontMatter = Record<string, unknown>;

const FRONT_MATTER = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

export function splitNote(content: string): { yaml: string | null; body: string } {
  const match = content.match(FRONT_MATTER);
  if (!match) return { yaml: null, body: content.trim() };
  return { yaml: match[1] ?? "", body: content.slice(match[0].length).trim() };
}

// Sent their own way, or only useful in Obsidian or to another plugin.
const NOT_SENT = new Set([
  "title", "date", "created", "modified", "uuid", "status", "type", "slug", "address", "tags", "mastodon",
  "neato", "neato_url", "neato_sync", "neato_template", "neato_file",
  "entry", "paste_id", "paste_url", "statuslog", "somepics",
  "aliases", "alias", "cssclass", "cssclasses", "position",
]);

function plain(value: unknown): string | number | boolean | null {
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" || typeof value === "boolean") return value;
  return null;
}

/**
 * Front matter for Neato. A field left empty in the note comes out as null, which
 * takes it off the page. Nested fields are skipped.
 */
export function buildFrontMatter(note: FrontMatter, tags: string[]): FrontMatter {
  const out: FrontMatter = {};
  for (const [key, value] of Object.entries(note)) {
    const name = key.toLowerCase();
    if (NOT_SENT.has(name) || !/^[\w-]+$/.test(key)) continue;
    // Obsidian Publish uses publish: true. Neato expects a time there, and hides the page otherwise.
    if (name === "publish" && typeof value === "boolean") continue;
    // In Neato, location moves the page to that address. On a post, "Minneapolis" isn't one.
    if (name === "location") {
      const path = locationOf(note);
      if (path) out.location = path;
      continue;
    }
    // Neato's templates are files. A weblog.lol template name ("Page Template") means nothing there.
    if (name === "template" && textValue(value) && !/\.(html|php)$/i.test(textValue(value).trim())) continue;

    if (value === null || value === undefined || value === "") out[key] = null;
    else if (Array.isArray(value)) out[key] = value.map(plain).filter((v) => v !== null);
    else if (plain(value) !== null) out[key] = plain(value);
  }
  out.tags = tags.length > 0 ? tags : null;

  const toot = textValue(note.mastodon).trim();
  if (/^https?:\/\//.test(toot)) out.mastodon = toot;
  return out;
}

/** The address a note asks for, or "". Pages can leave out the slash, like weblog.lol's do. */
export function locationOf(fm: FrontMatter): string {
  const text = textValue(fm.location).trim();
  const isPage = textValue(fm.type).trim().toLowerCase() === "page";
  return text.startsWith("/") || (isPage && /^[\w/-]+$/.test(text)) ? tidyPath(text) : "";
}

export function publishedTags(tags: unknown, skipNested: boolean): string[] {
  const list: unknown[] = Array.isArray(tags) ? tags : typeof tags === "string" ? tags.split(",") : [];
  return list
    .map((tag) => textValue(tag).trim().replace(/^#/, ""))
    .filter((tag) => tag !== "" && !(skipNested && tag.includes("/")));
}

/** Short fingerprint of a page, to tell whether it was changed on Neato since we last sent it. */
// Neato writes modified and uuid into pages by itself when it builds, so those don't count
// (which is also why the API's own hash can't be used for this).
export function fingerprint(page: { front_matter: FrontMatter; body: string }): string {
  const fm = page.front_matter ?? {};
  const fields = Object.keys(fm)
    .filter((key) => !["modified", "uuid"].includes(key.toLowerCase()))
    .sort()
    .map((key) => [key, fm[key]]);
  return hash(JSON.stringify([fields, page.body.trim()]));
}

/** The same for a template. Line endings and blank lines around it don't count. */
export function textFingerprint(text: string): string {
  return hash(text.replace(/\r\n/g, "\n").trim());
}

const CODE_BLOCK = /^(`{3,})(?:html|php)\b[^\n]*\n([\s\S]*?)\n?^\1[ \t]*\r?$/m;

/** What's in the note's first ```html block, or null. */
export function codeBlock(text: string): string | null {
  return text.match(CODE_BLOCK)?.[2].trim() || null;
}

/** What's in the note's first code block of one language, or null. */
export function fencedBlock(text: string, language: "php" | "yaml"): string | null {
  const block = new RegExp(`^(\`{3,})${language}\\b[^\\n]*\\n([\\s\\S]*?)\\n?^\\1[ \\t]*\\r?$`, "m");
  return text.match(block)?.[2].trim() || null;
}

/** What's in the note's first code block, whatever its language, or null. */
export function firstBlock(text: string): string | null {
  return text.match(/^(`{3,})[^`\n]*\n([\s\S]*?)\n?^\1[ \t]*\r?$/m)?.[2].trim() || null;
}

export function replaceCodeBlock(content: string, code: string): string {
  const block = `\`\`\`html\n${code.trim()}\n\`\`\``;
  return CODE_BLOCK.test(content) ? content.replace(CODE_BLOCK, () => block) : `${content.trimEnd()}\n\n${block}\n`;
}

// cyrb53: small, fast, and the same on every device. It isn't for security.
function hash(text: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `h${(b >>> 0).toString(16).padStart(8, "0")}${(a >>> 0).toString(16).padStart(8, "0")}`;
}

export type LinkTarget = { url: string } | { missing: true } | null;

// Code comes first so links and comments inside it are left alone.
const CODE = "(`{3,}[\\s\\S]*?`{3,}|~{3,}[\\s\\S]*?~{3,}|`[^`\\n]+`)";

/**
 * Turns [[wikilinks]] into real links where the other note is on Neato, or plain text
 * where it isn't, and drops %%comments%%. ![[embeds]] stay so they can be warned about.
 */
export function resolveBody(body: string, find: (name: string) => LinkTarget): { text: string; missing: string[] } {
  const missing: string[] = [];
  const noComments = body.replace(new RegExp(`${CODE}|%%[\\s\\S]*?%%`, "g"), (_m, code?: string) => code ?? "");
  const links = new RegExp(`${CODE}|(!?)\\[\\[([^\\]#|]*)(?:#([^\\]|]*))?(?:\\|([^\\]]*))?\\]\\]`, "g");
  const text = noComments.replace(
    links,
    (match, code?: string, bang?: string, target?: string, heading?: string, alias?: string) => {
      if (code || bang) return match;
      const name = (target ?? "").replace(/\\$/, "").trim(); // \| is how tables write the pipe
      const shown = alias?.trim() || name || (heading ?? "").trim();
      if (!name) return shown;
      const found = find(name);
      if (!found) return shown;
      if ("missing" in found) {
        missing.push(shown);
        return shown;
      }
      return `[${shown}](${found.url})`;
    }
  );
  return { text: text.trim(), missing };
}

/** Images that only exist in the vault: ![[photo.png]] or ![](folder/photo.png). */
export function localImages(body: string): string[] {
  const found: string[] = [];
  const pattern = new RegExp(`${CODE}|!\\[\\[([^\\]]+)\\]\\]|!\\[[^\\]]*\\]\\(([^)\\s]+)[^)]*\\)`, "g");
  for (const m of body.matchAll(pattern)) {
    if (m[2]) found.push(m[2]);
    else if (m[3] && !/^(https?:|data:|\/)/i.test(m[3])) found.push(m[3]);
  }
  return found;
}

/** The file part of an embed: "trip/pic one.jpg|300" and "trip/pic%20one.jpg" are both "trip/pic one.jpg". */
export function photoName(target: string): string {
  const name = target.split("|")[0].split("#")[0].replace(/\\$/, "").trim();
  try {
    return decodeURIComponent(name);
  } catch {
    return name; // a real % in the name
  }
}

/** Points every use of one local image at its web address, keeping its alt text. */
export function replaceLocalImages(body: string, target: string, url: string): string {
  const pattern = new RegExp(`${CODE}|!\\[\\[([^\\]]+)\\]\\]|!\\[([^\\]]*)\\]\\(([^)\\s]+)[^)]*\\)`, "g");
  return body.replace(pattern, (match, code?: string, embed?: string, alt?: string, path?: string) => {
    if (code || (embed ?? path) !== target) return match;
    // ![[photo.jpg|A red barn]] has alt text. ![[photo.jpg|300]] is only a size.
    const words = embed ? embed.split("|").slice(1).filter((part) => !/^\d+(x\d+)?$/.test(part.trim())).join(" ").trim() : alt ?? "";
    return `![${words}](${url})`;
  });
}

/** The first few words of a post, for posts without a title. */
export function firstWords(body: string, count: number): string {
  const line = body
    .replace(/!\[[^\]]*\]\([^)]*\)|!\[\[[^\]]*\]\]|<[^>]+>/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .split("\n")
    .map((l) => l.replace(/[^\p{L}\p{N}\s'’-]/gu, "").trim())
    .find(Boolean);
  return line ? line.split(/\s+/).slice(0, count).join(" ") : "";
}

/** Only the first few words are used when count is set. */
export function slugify(text: string, count = 0): string {
  const words = text.trim().split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));
  return (count > 0 ? words.slice(0, count) : words)
    .join(" ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f'’]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

/** Fills {slug}, {year}, {month} and {day}. The date is YYYY-MM-DD…. */
export function fillAddress(format: string, slug: string, date: string): string {
  const [year, month, day] = date.slice(0, 10).split("-");
  const path = format
    .replace(/\{slug\}/g, slug)
    .replace(/\{year\}/g, year)
    .replace(/\{month\}/g, month)
    .replace(/\{day\}/g, day);
  return `/${path}/`.replace(/\/{2,}/g, "/");
}

/** The note's neato: field, which is "site/path/to/page.md". */
export function parsePageRef(value: unknown): { site: string; page: string } | null {
  const text = textValue(value).trim();
  const slash = text.indexOf("/");
  if (slash < 1 || slash === text.length - 1) return null;
  return { site: text.slice(0, slash), page: text.slice(slash + 1) };
}

/**
 * Neato's text, put back the way the note writes it. Paragraphs that didn't change keep the
 * note's own version, so their [[links]] and comments survive. In the others, links to notes
 * become [[links]] again.
 */
export function restoreBody(
  fromNeato: string,
  noteBody: string,
  resolve: (text: string) => string,
  noteFor: (path: string) => string | null
): string {
  const theirs = fromNeato.trim();
  if (resolve(noteBody).trim() === theirs) return noteBody;

  const original = new Map<string, string>();
  for (const part of noteBody.split(/\n{2,}/)) {
    const sent = resolve(part);
    if (sent && !original.has(sent)) original.set(sent, part.trim());
  }
  const links = new RegExp(`${CODE}|(!?)\\[([^\\]]+)\\]\\((/[^)\\s]*)\\)`, "g");
  return theirs
    .split(/(\n{2,})/)
    .map((part) => original.get(part.trim()) ?? part.replace(links, (match, code?: string, bang?: string, text?: string, path?: string) => {
      if (code || bang) return match;
      const name = noteFor(path ?? "");
      if (!name) return match;
      return name === text ? `[[${name}]]` : `[[${name}|${text}]]`;
    }))
    .join("");
}

/** Lines that are in one text but not the other. */
export function lineChanges(before: string, after: string): { removed: string[]; added: string[] } {
  const lines = (text: string) => text.split("\n").map((line) => line.trim()).filter(Boolean);
  const old = lines(before);
  const now = lines(after);
  const oldSet = new Set(old);
  const nowSet = new Set(now);
  return { removed: old.filter((l) => !nowSet.has(l)), added: now.filter((l) => !oldSet.has(l)) };
}

/** The same content with a new body. The properties are left exactly as they were. */
export function replaceBody(content: string, body: string): string {
  const match = content.match(FRONT_MATTER);
  return `${match ? match[0] : ""}${body.trim()}\n`;
}

/** An address with a slash at both ends, so /about and /about/ compare as the same. */
export function tidyPath(path: string): string {
  return `/${path}/`.replace(/\/{2,}/g, "/");
}

/** Where Neato puts a page that has no location: blog/hello.md is at /blog/hello/. */
export function defaultPath(page: string): string {
  return tidyPath(page.replace(/\.md$/i, "").replace(/(^|\/)index$/i, ""));
}

/** The note's file name after publishing: 2026-12-27_the-slug, from its date and its address on the site. */
export function noteName(path: string, day: string): string {
  const slug = (path.split("/").filter(Boolean).pop() ?? "").replace(/^\d{4}-\d{2}-\d{2}-(?=.)/, "");
  const safe = slug.replace(/[\\/:*?"<>|#^[\]]/g, "-");
  return safe && day ? `${day}_${safe}` : safe;
}
