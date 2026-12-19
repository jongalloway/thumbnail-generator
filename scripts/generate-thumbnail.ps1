param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Arguments
)

$scriptDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path
$renderer = Join-Path $scriptDirectory "hosted-render.mjs"
node $renderer @Arguments
