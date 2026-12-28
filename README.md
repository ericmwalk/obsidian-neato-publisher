# Neato Publisher

Publish and update posts and pages on your [Neato](https://neato.pub) site from Obsidian, and share new posts to Mastodon.

This is an independent plugin. It isn't made or supported by Neatnik.

## Before you start

- You need a Neato account with a site. Neato is a paid service.
- The Blog Power-Up has to be on for blog posts.
- This plugin connects to `neato.pub` to publish your notes. If you turn on Mastodon sharing from the plugin, it also connects to your Mastodon server, and downloads the photos in the post so it can attach them.
- Your keys are kept in this plugin's `data.json` file inside your vault, as plain text. If you sync or share your vault, they go with it.

## Setup

1. Make an API key at [neato.pub/keys](https://neato.pub/keys). **Content** is the right level.
2. Paste it into the plugin's settings and choose **Check**.
3. Pick your site.

## Commands

| Command | What it does |
|---|---|
| Publish or update this note | Sends the note and publishes your site. The rocket icon does the same. |
| Publish a folder | Sends every note in a folder with `status: published`, then publishes your site once. Shows you a summary first, never posts to Mastodon, and skips notes that haven't changed. |
| Upload this note's photos to Neato | Uploads them and swaps in their links, without publishing |
| Get this note's changes from Neato | Brings edits you made on Neato into the note, after showing you what changes |
| Post this note to Mastodon | Opens the toot window for a post that's already live |
| Open this note's page on the web | Opens it in your browser |
| Delete this note's page from Neato | Takes it off your site and keeps the note |

Publishing on Neato publishes the **whole site**, so any other changes you saved there go live too.

## Properties

```yaml
---
title: My post
date: 2026-12-27 09:00
status: published
tags:
  - running
---
```

| Property | What it does |
|---|---|
| `status` | `published` or `draft`. The plugin asks if it's missing. |
| `title` | Optional |
| `date` | A date in the future schedules the post |
| `type: page` | Makes a page instead of a blog post |
| `slug` | Used for the address when a page is first made |
| `location` | The page's address on your site, like `/2026/12/27/my-post/`. The plugin fills it in when it isn't the usual one. Change it to move the page. |
| `mastodon` | The toot's link, or `skip` |

Other simple properties, like `description`, `template` and `image`, are sent along. Leave one empty to take it off the page.

The plugin adds `neato` and `neato_sync` to keep track of the page. Leave those alone.

## Good to know

- `[[Links]]` to notes that are on Neato become real links. Others become plain text.
- Notes can be renamed after publishing (`2026-12-27_my-first-post`) and moved into `yyyy/mm` folders. Both are off until you turn them on. Publish a folder never renames or moves anything.
- `%%Comments%%` are left out.
- Photos that are only in your vault can be uploaded to Neato when you publish. Their links are swapped into the note, and you can choose to have the originals deleted from your vault. Neato takes JPEG, PNG, GIF and WebP up to 40 MB, but not HEIC.
- Photos that are already online, like ones on your own CDN, are left alone.
- If the page was changed on Neato since you last sent it, the plugin asks which version to keep.

## License

MIT
