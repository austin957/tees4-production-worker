param([switch]$Package)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
if (!$Package) { . "$PSScriptRoot\..\scripts\release-swap.ps1" }
$tmp=Join-Path ([IO.Path]::GetTempPath()) ('tees4-offline-'+[guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp -ErrorAction Stop | Out-Null
function Expand-Fixture($dest,$kind,$map) {
  if ($Package) {
    [IO.Compression.ZipFile]::ExtractToDirectory("$PSScriptRoot\$kind.zip",$dest)
  } else {
    [IO.Directory]::CreateDirectory($dest) | Out-Null
    foreach ($i in 1..215) {
      [IO.File]::WriteAllText("$dest\$i.js","$kind-$i")
      $map["$i.js"]=(Get-FileHash -LiteralPath "$dest\$i.js").Hash
    }
  }
}
try {
  if (!$Package) { $old=@{}; $new=@{} }
  $live="$tmp\dist"
  $next="$tmp\stage"
  $backup="$tmp\original"
  Expand-Fixture $live rollback $old
  Expand-Fixture $next candidate $new
  Assert-ReleaseTree $live $old
  Assert-ReleaseTree $next $new
  $sample=@($new.Keys | Sort-Object)[0]
  foreach ($case in 'abort','missing','digest','interrupted','verification') {
    $caught=$false
    if ($case -eq 'missing') { [IO.File]::Move("$next\$sample","$tmp\missing") }
    if ($case -eq 'digest') {
      [IO.File]::Move("$next\$sample","$tmp\missing")
      [IO.File]::WriteAllText("$next\$sample",'changed')
    }
    try {
      Invoke-ReleaseSwap $live $next $backup "$tmp\failed" $old $new {
        if ($case -eq 'abort') { throw 'Operator abort' }
        if ($case -eq 'interrupted') { [IO.Directory]::Move($next,"$tmp\interrupted") }
      } {
        if ($case -eq 'verification') { [IO.File]::AppendAllText("$live\$sample",'drift') }
      }
    } catch {
      $cause=$_.Exception.GetBaseException()
      $caught=switch ($case) {
        abort { $cause.Message -eq 'Operator abort' }
        missing { $cause.Message -eq 'Incomplete distribution' }
        digest { $cause.Message -eq "Digest mismatch $sample" }
        interrupted { $cause -is [IO.DirectoryNotFoundException] }
        verification { $cause.Message -eq "Digest mismatch $sample" }
      }
      if (!$caught) { throw }
    }
    if (!$caught -or (Test-Path -LiteralPath $backup)) { throw "Failed negative $case" }
    Assert-ReleaseTree $live $old
    if ($case -eq 'digest') { [IO.File]::Move("$next\$sample","$tmp\wrong") }
    if ($case -in 'missing','digest') { [IO.File]::Move("$tmp\missing","$next\$sample") }
    if ($case -eq 'interrupted') { [IO.Directory]::Move("$tmp\interrupted",$next) }
    if ($case -eq 'verification') { Expand-Fixture $next candidate $new }
    Write-Output "PASS $case original=215"
  }
  Invoke-ReleaseSwap $live $next $backup "$tmp\reject" $old $new {} {}
  Write-Output 'PASS installation candidate=215 preserved=215'
  Invoke-ReleaseSwap $live $backup "$tmp\withdrawn" "$tmp\reject" $new $old {} {}
  Assert-ReleaseTree $live $old
  Write-Output 'PASS rollback original=215'
} finally {
  if ((Split-Path -Leaf $tmp) -match '^tees4-offline-[0-9a-f-]{36}$' -and (Split-Path -Parent $tmp) -eq [IO.Path]::GetTempPath().TrimEnd('\')) {
    Remove-Item -LiteralPath $tmp -Recurse -Force
  }
}
