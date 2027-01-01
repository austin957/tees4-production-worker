function Assert-ReleaseTree($directory,$pins) {
  if ($pins.Count -ne 215) { throw 'Invalid inventory' }
  $todo = [Collections.Generic.Stack[string]]::new()
  $todo.Push($directory)
  $seen = 0
  while ($todo.Count) {
    $folder = $todo.Pop()
    if ([IO.File]::GetAttributes($folder) -band 1024) { throw 'Redirected directory' }
    foreach ($path in [IO.Directory]::EnumerateFileSystemEntries($folder)) {
      $attr = [IO.File]::GetAttributes($path)
      if ($attr -band 1024) { throw 'Redirected entry' }
      if ($attr -band 16) { $todo.Push($path); continue }
      $key = $path.Substring($directory.Length+1).Replace('\','/')
      if (!$pins.ContainsKey($key) -or $pins.Keys -cnotcontains $key) { throw "Unexpected file $key" }
      if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $pins[$key]) { throw "Digest mismatch $key" }
      $seen++
    }
  }
  if ($seen -ne 215) { throw 'Incomplete distribution' }
}

function Invoke-ReleaseSwap($liveDir,$incoming,$savedDir,$failedDir,$prior,$target,[scriptblock]$gate,[scriptblock]$verify) {
  foreach ($name in @($savedDir,$failedDir)) {
    if (Test-Path -LiteralPath $name) { throw 'Prior transition exists' }
  }
  Assert-ReleaseTree $incoming $target
  Assert-ReleaseTree $liveDir $prior
  & $gate
  [IO.Directory]::Move($liveDir,$savedDir)
  $placed = $false
  try {
    [IO.Directory]::Move($incoming,$liveDir)
    $placed = $true
    & $verify
    Assert-ReleaseTree $liveDir $target
    Assert-ReleaseTree $savedDir $prior
  } catch {
    Assert-ReleaseTree $savedDir $prior
    if ($placed) {
      if ([IO.File]::GetAttributes($liveDir) -band 1024) { throw 'Unexpected installed link' }
      [IO.Directory]::Move($liveDir,$failedDir)
    }
    [IO.Directory]::Move($savedDir,$liveDir)
    Assert-ReleaseTree $liveDir $prior
    throw
  }
}
