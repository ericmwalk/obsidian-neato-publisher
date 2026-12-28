# Dev Log — Neato Publisher

---

## v0.1.5 — unreleased (first release)

### Release notes (draft, for the GitHub release)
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
