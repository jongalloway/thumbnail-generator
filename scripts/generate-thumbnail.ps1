param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Arguments
)

$ErrorActionPreference = "Stop"
$localApplicationData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
if ([string]::IsNullOrWhiteSpace($localApplicationData)) {
    $localApplicationData = Join-Path $HOME ".cache"
}
$cacheDirectory = Join-Path $localApplicationData "ThumbnailGenerator"
$renderer = Join-Path $cacheDirectory "thumbnail-render.mjs"
New-Item -ItemType Directory -Path $cacheDirectory -Force | Out-Null
Invoke-WebRequest `
    -Uri "https://jongalloway.github.io/thumbnail-generator/thumbnail-render.mjs" `
    -OutFile $renderer
& node $renderer @Arguments
exit $LASTEXITCODE
