[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('Install','Rehearse','Preflight')][string]$Mode,[switch]$OwnerAttestation)
$ErrorActionPreference='Stop'
function Assert-ReleasePin($path,$expected) {
  $file=Get-Item -LiteralPath $path -Force
  if ($file.PSIsContainer -or ($file.Attributes -band 1024) -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -cne $expected) {throw 'Release entry point mismatch'}
}
if($Mode -ceq 'Preflight'){
  $observer=Join-Path $PSScriptRoot 'Invoke-ReleasePreflight.ps1'
  Assert-ReleasePin $observer '2CEC535D16673069FD79E45EE3266685D795EA23D6CAFAA65E36E09FC01C7A1C'
  & $observer -Mode Preflight -OwnerAttestation:$OwnerAttestation
  return
}
if($OwnerAttestation -or $Mode -cnotin 'Install','Rehearse'){throw 'Invalid mode'}
$original=Join-Path $PSScriptRoot 'Install-Maintenance.ps1'
Assert-ReleasePin $original '1E4014341547F66184F4FCA7566E60AFE58C7AE4927AF4395D0D68443C1F641B'
& $original -Mode $Mode
