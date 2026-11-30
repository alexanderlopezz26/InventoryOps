param([string]$OutputDirectory = 'artifacts')

$ErrorActionPreference = 'Stop'
$tag = 'v1.2.0'
$root = Split-Path -Parent $PSScriptRoot
$commit = git -C $root rev-parse --verify "$tag^{commit}"
if ($LASTEXITCODE -ne 0) { throw "Etiqueta local requerida: $tag" }

$allowed = '^(?:\.gitignore|[A-Z][A-Z0-9_]+\.md|[a-z-]+\.(?:mjs|js|sql|css|json)|(?:docs|scripts|test)/[a-z0-9.-]+\.(?:html|json|mjs|ps1)|evidence/(?:manifest\.json|screenshots/0[1-6]-[a-z]+\.png))$'
$expected = [Collections.Generic.Dictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase)
$entries = git -C $root ls-tree -r $commit
if ($LASTEXITCODE -ne 0) { throw 'No se pudo leer el árbol versionado.' }
foreach ($entry in $entries) {
  if ($entry -cnotmatch '^100(?:644|755) blob ([a-f0-9]{40})\t(.+)$') {
    throw 'El árbol contiene un objeto inesperado.'
  }
  $blob, $path = $Matches[1], $Matches[2]
  if ($path -cnotmatch $allowed -or $path -eq 'CONTINUE_NEXT_SESSION.md') {
    throw "Archivo fuera del alcance del ZIP: $path"
  }
  $expected.Add($path,$blob)
}
foreach ($required in @('README.md','package.json','app.mjs','planning.mjs','docs/arquitectura.html','docs/fuentes.sha256.json','DEVELOPANYTHING_EVALUATION_FINAL.md','evidence/manifest.json')) {
  if (!$expected.ContainsKey($required)) { throw "Falta en la etiqueta: $required" }
}

$output = [IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Force -Path $output | Out-Null
$name = "InventoryOps-$tag-VALIDATION.zip"
$zip = Join-Path $output $name
if ((Test-Path -LiteralPath $zip) -or (Test-Path -LiteralPath "$zip.sha256")) {
  throw 'El archivo de entrega o su huella ya existe. Elige otro directorio.'
}
$temporary = Join-Path $output ('.inventoryops-'+[guid]::NewGuid().ToString('N')+'.zip')
$prefix = 'InventoryOps/'
try {
  git -C $root -c core.autocrlf=false archive --format=zip "--prefix=$prefix" "--output=$temporary" $commit
  if ($LASTEXITCODE -ne 0) { throw 'No se pudo generar el ZIP.' }
  $archive = [IO.Compression.ZipFile]::OpenRead($temporary)
  try {
    $checked = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $buffer = [byte[]]::new(65536)
    foreach ($item in $archive.Entries) {
      if (!$item.FullName.StartsWith($prefix,[StringComparison]::Ordinal) -or $item.FullName -match '(^|/)\.\.(/|$)|\\') {
        throw 'Ruta inválida en el ZIP.'
      }
      if ($item.FullName.EndsWith('/')) { continue }
      $path = $item.FullName.Substring($prefix.Length)
      if (!$expected.ContainsKey($path) -or !$checked.Add($path)) { throw "Entrada inesperada: $path" }
      $hash = [Security.Cryptography.IncrementalHash]::CreateHash([Security.Cryptography.HashAlgorithmName]::SHA1)
      $stream = $item.Open()
      try {
        $header = [Text.Encoding]::ASCII.GetBytes('blob '+$item.Length+[char]0)
        $hash.AppendData($header)
        while (($read = $stream.Read($buffer,0,$buffer.Length)) -gt 0) { $hash.AppendData($buffer,0,$read) }
        $actual = [Convert]::ToHexString($hash.GetHashAndReset()).ToLowerInvariant()
        if ($actual -cne $expected[$path]) { throw "Contenido distinto del objeto Git: $path" }
      } finally {
        $stream.Dispose()
        $hash.Dispose()
      }
    }
    if ($checked.Count -ne $expected.Count) { throw 'El ZIP tiene archivos faltantes.' }
  } finally { $archive.Dispose() }
  $sha = (Get-FileHash -LiteralPath $temporary -Algorithm SHA256).Hash.ToLowerInvariant()
  [IO.File]::Move($temporary,$zip)
  [IO.File]::WriteAllText("$zip.sha256","$sha  $name"+[Environment]::NewLine)
  [pscustomobject]@{ tag=$tag; commit=$commit; files=$expected.Count; sha256=$sha; archive=$name }
} finally {
  if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary }
}
