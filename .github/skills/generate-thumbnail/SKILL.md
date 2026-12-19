---
name: generate-thumbnail
description: Generate a thumbnail for a .NET blog post using the hosted Thumbnail Generator. Use when an agent needs to create or update a post thumbnail without cloning the generator repository.
---

# Generate a blog thumbnail

Use the hosted Thumbnail Generator; do not clone this repository or install its dependencies.

## Inputs

Use the `dotnet-blog` template. Provide the post title and, when available, a short subtitle, pill, and preset logo IDs. If no background is specified, the site selects one at random. Supply a background ID to make the result reproducible.

## Browser-capable hosts

1. Open a URL at `https://jongalloway.github.io/thumbnail-generator/` with `render=1`, `template=dotnet-blog`, and URL-encoded fields such as `title`, `subtitle`, `pill`, `logos`, `background`, `format=png`, and `resolution=1200x630`.
2. Wait for `window.thumbnailGeneratorStatus.status` to become `complete` or `error`.
3. On success, retrieve `window.thumbnailGeneratorResult.imageUrl` from the page or activate the `#thumbnail-generator-download` link. Save the generated image to the requested path. Do not save a page screenshot.
4. Report the selected background from the result so the render can be repeated.

The HTML response is only the app shell; rendering happens in the page. A normal HTTP GET cannot return the generated image.

## Shell-only hosts

Use a locally installed Edge, Chrome, or Chromium. Choose either the .NET
single-file helper (.NET SDK 10 or later) or the Node.js helper (Node.js 22 or
later). Both are standalone and published alongside the hosted site; neither
requires Playwright or package installation.

.NET (PowerShell):

```powershell
$renderer = Join-Path $env:TEMP "thumbnail-render.cs"
Invoke-WebRequest -Uri "https://jongalloway.github.io/thumbnail-generator/thumbnail-render.cs" -OutFile $renderer
dotnet run $renderer -- --title "Getting started with .NET" --format png --output "thumbnail.png"
```

.NET (Bash):

```bash
renderer="${TMPDIR:-/tmp}/thumbnail-render.cs"
curl --fail --silent --show-error --location \
  https://jongalloway.github.io/thumbnail-generator/thumbnail-render.cs \
  --output "$renderer"
dotnet run "$renderer" -- --title "Getting started with .NET" --format png --output thumbnail.png
```

Node.js (PowerShell):

```powershell
$renderer = Join-Path $env:TEMP "thumbnail-render.mjs"
Invoke-WebRequest -Uri "https://jongalloway.github.io/thumbnail-generator/thumbnail-render.mjs" -OutFile $renderer
node $renderer --title "Getting started with .NET" --format png --output "thumbnail.png"
```

Node.js (Bash):

```bash
renderer="${TMPDIR:-/tmp}/thumbnail-render.mjs"
curl --fail --silent --show-error --location \
  https://jongalloway.github.io/thumbnail-generator/thumbnail-render.mjs \
  --output "$renderer"
node "$renderer" --title "Getting started with .NET" --format png --output thumbnail.png
```

Add `--background <id>` for a reproducible background. Use `--subtitle`, `--pill`, `--logos`, `--resolution`, and `--topic` as needed. For topic-based templates, `--topic` overrides `--title`.

Verify that the output file exists and is an image before reporting success. If no browser is installed or available to the host, report that requirement rather than saving the HTML response as an image.
