param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Arguments
)

$ErrorActionPreference = "Stop"
$cacheDirectory = Join-Path $env:LOCALAPPDATA "ThumbnailGenerator"
$renderer = Join-Path $cacheDirectory "thumbnail-render.mjs"
New-Item -ItemType Directory -Path $cacheDirectory -Force | Out-Null
Invoke-WebRequest `
    -Uri "https://jongalloway.github.io/thumbnail-generator/thumbnail-render.mjs" `
    -OutFile $renderer
& node $renderer @Arguments
exit $LASTEXITCODE
