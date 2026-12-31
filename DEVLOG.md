# Dev Log — Neato Publisher

---

## v0.1.15 — unreleased

- Scripts, stylesheets and other files: a note with `neato_file: js/header.js` puts its first code block at that address on the site. Asks before replacing a file that's different on Neato.
- Publish a folder sends those notes too, and publishes the site once.

---

## v0.1.14 — unreleased

- Fixed: pages moved out of the blog's folder were still listed as posts, because Neato's `type: post` came along. Publishing them again takes it out.

---

## v0.1.13 — unreleased

- Publishing one note also moves its page to the "Posts outside your blog" folder when it should be there.
- Fixed: with "Move notes" on, publishing a note with that tag moved it to the posts folder in the vault. Those notes stay put now.

---

## v0.1.12 — unreleased

- Publish a folder moves posts that should be in the "Posts outside your blog" folder but aren't, and keeps their addresses. The old page is only deleted once the new one is there. The first window says how many will move, and how many new ones go in that folder.
- Fixed: settings changed on another device weren't used here until Obsidian was restarted.

---

## v0.1.11 — unreleased

- Posts outside your blog: posts with a chosen tag go in their own folder on Neato. Neato counts anything outside the blog's folder as a page, so they stay out of `{recent-posts}`, `{post-list}` and a posts-only feed. They keep the address Post address gives them. Posts already on Neato aren't moved.
- Power-Ups: a note with `neato_power_up: my-power-up` sends its first `yaml` and `php` code blocks to `power-ups/my-power-up/` and publishes the site. If the site can't be built with it, the plugin offers to put things back. Needs a Full access key.
- Fixed: a note with `Date` instead of `date` was sent with today's date and address.

---

## v0.1.10 — unreleased

- OMG.lol Publisher 3.1.0 or newer can publish a status to Neato as well, through `statuses` on the plugin. The toot goes out without its window, since the status window already asked, and the note stays in the status folder.

---

## v0.1.9 — unreleased

- Templates: a note with `neato_template: post` sends its first `html` code block to that template and publishes the site. Get this note's changes from Neato works on them too. Text outside the code block stays in the note.
- Asks before replacing a template that was changed on Neato, or that the note has never sent. A template that includes itself isn't sent, since Neato can't build the site with one.
- Publish a folder skips template notes.
- Notes with `statuslog` (statuses from OMG.lol Publisher) are no longer moved to the posts folder.

---

## v0.1.8 — unreleased

- Fixed: with Post address set, new posts landed under the blog's folder (`/blog/2026/12/26/slug/`). Neato's `address` for a blog post is a place inside that folder. The plugin now sends `location` too, which sets the exact address.
- Publishing to a site with the Blog Power-Up turned off explains what to turn on, and Publish a folder stops there.
- The settings page keeps its place when a setting adds or hides others.
- Posts share one `slug`. The plugin saves it when it makes a post's address, and no longer writes `location` when Post address and the slug already give the same address. A leftover `location` that says the same thing is removed the next time the note is published.
- A note with `entry` (a weblog.lol post) and no slug isn't given one, since its weblog address may use a different slug. It gets `location` instead.
- Changing Post address, or a note's date or slug, doesn't move a page that is already on Neato. The page's address is written to `location` on the next publish.
- Folder for posts has a Choose button that opens a picker. Typing a path still works, for a folder that does not exist yet.

---

## v0.1.5 — 2026-12-28 (first release)

### Release notes
> First release. Publish notes to a [Neato](https://neato.pub) site from Obsidian.
>
> - Publish or update a note as a post or page, save it as a draft, or schedule it with a future date
> - Publish a folder: sends every published note in it, then publishes the site once
> - Get changes made on Neato back into the note, with a summary before anything changes
> - Upload photos that are only in your vault to Neato, with an option to delete the originals
> - Share new posts to Mastodon from an editable window, or let Neato's Fediverse Power-Up do it
> - Dated addresses, a word limit for `{slug}`, and links between notes
> - Rename notes and move posts into yyyy/mm folders after publishing
> - Needs Obsidian 1.6.6 or newer

### How it works
- Notes keep `neato` (site and file on Neato), `neato_sync` (fingerprint) and `location` (path, only when it isn't the default). The domain is never stored in a note, so the site can move to another domain.
- `neato_sync` is the plugin's own fingerprint. Neato rewrites `modified` and `uuid` when it builds, so the API's `hash` changes by itself and can't show whether someone edited the page.
- Neato needs a title to make a page. Untitled posts are created as a draft with their first words, then the title is removed before publishing.
- Neato names files after the title. When the name is taken, the date and time are added.
- `fediverse` is only set when a post is first made. Turning it off later makes Neato delete the toot.
- Files on Neato are never renamed. It isn't documented whether the Fediverse Power-Up would treat a renamed file as a new post.
- Publish a folder skips unchanged notes, so a stopped run can be run again. It never toots, renames or moves notes.

### Still to try on a real site
- A toot from the plugin's window, Publish a folder, and phones and tablets
