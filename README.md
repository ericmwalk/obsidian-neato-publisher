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
| `slug` | Used for the address when a page is first made. The plugin fills it in for posts when Post address uses `{slug}`. |
| `location` | The page's address on your site, like `/2026/12/27/my-post/`. The plugin fills it in when the date and slug don't already give it. Change it to move the page. |
| `mastodon` | The toot's link, or `skip` |

Other simple properties, like `description`, `template` and `image`, are sent along. Leave one empty to take it off the page.

The plugin adds `neato` and `neato_sync` to keep track of the page. Leave those alone.

## Templates

A note can hold one of your site's templates:

````markdown
---
neato_template: post
---
Notes to yourself can go here.

```html
<!DOCTYPE html>
...
```
````

**Publish or update this note** sends the code block to `post.html`, or makes it if your site doesn't have it, then publishes your site. You're asked first if the template was changed on Neato. **Get this note's changes from Neato** brings its version into the note. Only the first `html` block is used.

## Power-Ups

A note can hold a Power-Up you wrote:

````markdown
---
neato_power_up: my-power-up
---
```yaml
name: My Power-Up
...
```

```php
<?php
...
```
````

**Publish or update this note** sends them as `power-up.yaml` and `my-power-up.php`, then publishes your site. If the site can't be built with it, you can put things back the way they were. Neato only lets a **Full access** key change Power-Ups. That key can change your site's settings and domains too, so pick only the sites that need it.

## Scripts, stylesheets and other files

A note can hold a file for your site, so it's served from your own address:

````markdown
---
neato_file: js/header.js
---
```js
...
```
````

**Publish or update this note** puts the first code block at `/js/header.js` on your site, exactly as written, then publishes. In a template that's `<script src="/js/header.js"></script>`. Any text file works, except pages and PHP. **Publish a folder** sends every one in the folder and publishes once. You're asked first if the file is different on Neato. Changing `neato_file` later makes a new file, and the old one stays on your site.

## Posts outside your blog

Short posts like statuses can stay out of your post lists. In the settings, pick a tag and a folder on Neato. New posts with that tag go in that folder, at the same kind of address as your other posts. To Neato they're pages, so they use your page template unless the Tags Power-Up picks another one for that tag, and a posts-only feed leaves them out.

If some went to your blog before this was set, run **Publish a folder** on them again. It moves them and keeps their addresses.

## Statuses

With [OMG.lol Publisher](https://github.com/ericmwalk/obsidian-omglol-publisher) 3.1.0 or newer, a status can go to status.lol and your Neato site at once. Turn on **Neato** in that plugin's settings. The toot uses the Mastodon settings in this one.

## Good to know

- `[[Links]]` to notes that are on Neato become real links. Others become plain text.
- Notes can be renamed after publishing (`2026-12-27_my-first-post`) and moved into `yyyy/mm` folders. Both are off until you turn them on. Publish a folder never renames or moves anything.
- `%%Comments%%` are left out.
- Photos that are only in your vault can be uploaded to Neato when you publish. Their links are swapped into the note, and you can choose to have the originals deleted from your vault. Neato takes JPEG, PNG, GIF and WebP up to 40 MB, but not HEIC.
- Photos that are already online, like ones on your own CDN, are left alone.
- If the page was changed on Neato since you last sent it, the plugin asks which version to keep.

## License

MIT
