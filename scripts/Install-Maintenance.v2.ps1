[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('Install','Rehearse','Preflight')][string]$Mode)
$ErrorActionPreference='Stop'
function Assert-ReleasePin($path,$expected) {
  $file=Get-Item -LiteralPath $path -Force
  if ($file.PSIsContainer -or ($file.Attributes -band 1024) -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -cne $expected) {throw 'Release entry point mismatch'}
}
if($Mode -ceq 'Preflight'){
  $observer=Join-Path $PSScriptRoot 'Invoke-ReleasePreflight.ps1'
  Assert-ReleasePin $observer 'CF80C7F47CE30B7F36B2AA0C0983B931F55AAE422A8D13EFB3E1DC8BAE45AC59'
  & $observer -Mode Preflight
  return
}
if($Mode -cnotin 'Install','Rehearse'){throw 'Invalid mode'}
$original=Join-Path $PSScriptRoot 'Install-Maintenance.ps1'
Assert-ReleasePin $original '1E4014341547F66184F4FCA7566E60AFE58C7AE4927AF4395D0D68443C1F641B'
& $original -Mode $Mode
