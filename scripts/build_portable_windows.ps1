[CmdletBinding()]
param(
    [string]$OutputDirectory = (Join-Path $PSScriptRoot "..\artifacts\portable"),
    [string]$NodeZipPath = ""
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$nodeVersion = "24.24.0"
$nodeUrl = "https://nodejs.org/dist/v24.24.0/node-v24.24.0-win-x64.zip"
$nodeSha256 = "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc"

$webview2Url = "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/1.0.2903.40"
$webview2Sha256 = "ef128016dd1e51c59178c827ed5b8aa3322c57afa8675d930f8109505542ad74"

function Invoke-Checked {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [Parameter(Mandatory = $true)][string[]]$ArgumentList,
        [Parameter(Mandatory = $true)][string]$Description
    )
    & $FilePath @ArgumentList
    $code = $LASTEXITCODE
    if ($code -ne 0) {
        throw ("{0} exited with code {1}." -f $Description, $code)
    }
}

function Invoke-DownloadFile {
    param(
        [Parameter(Mandatory = $true)][string]$Url,
        [Parameter(Mandatory = $true)][string]$Destination
    )
    $curl = Get-Command "curl.exe" -ErrorAction SilentlyContinue
    if ($curl) {
        & $curl.Source -fSL --retry 5 --retry-all-errors --retry-delay 2 --speed-limit 10000 --speed-time 30 -o $Destination $Url
        if ($LASTEXITCODE -eq 0) { return }
    }
    Invoke-WebRequest -Uri $Url -OutFile $Destination -UseBasicParsing
}

function Get-VerifiedFile {
    param(
        [Parameter(Mandatory = $true)][string]$Url,
        [Parameter(Mandatory = $true)][string]$Destination,
        [Parameter(Mandatory = $true)][string]$ExpectedSha256,
        [string]$LocalCachePath = ""
    )
    if (-not [string]::IsNullOrWhiteSpace($LocalCachePath) -and (Test-Path -LiteralPath $LocalCachePath -PathType Leaf)) {
        Write-Host ("Using cached {0} and verifying SHA-256..." -f [IO.Path]::GetFileName($LocalCachePath)) -ForegroundColor Cyan
        Copy-Item -LiteralPath $LocalCachePath -Destination $Destination -Force
    } else {
        Write-Host ("Downloading and verifying {0}..." -f [IO.Path]::GetFileName($Destination)) -ForegroundColor Cyan
        Invoke-DownloadFile -Url $Url -Destination $Destination
    }
    $actual = (Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $ExpectedSha256) {
        Remove-Item -LiteralPath $Destination -Force -ErrorAction SilentlyContinue
        throw ("SHA-256 verification failed for {0} (expected {1}, got {2})." -f $Url, $ExpectedSha256, $actual)
    }
}

$repositoryRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot ".."))
$git = Get-Command "git.exe" -ErrorAction SilentlyContinue
if (-not $git) { $git = Get-Command "git" -ErrorAction SilentlyContinue }
if (-not $git) { throw "Git is required to build the portable package from tracked sources." }

& $git.Source -C $repositoryRoot rev-parse --is-inside-work-tree | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Target directory is not a Git repository." }
$commit = (& $git.Source -C $repositoryRoot rev-parse --short=12 HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace($commit)) {
    throw "Could not determine Git HEAD commit."
}

$treeLines = & $git.Source -C $repositoryRoot ls-tree -r HEAD
if ($LASTEXITCODE -ne 0) { throw "Could not inspect Git tree." }
foreach ($line in $treeLines) {
    if ($line -match '^120000 blob ') {
        throw "Portable distribution does not allow symlinks in Git tree."
    }
    $tab = $line.IndexOf([char]9)
    if ($tab -lt 0) { continue }
    $trackedPath = $line.Substring($tab + 1).Replace("\", "/")
    if ($trackedPath -match '(?i)(^|/)(data|dist|node_modules|artifacts)(/|$)' -or
        ($trackedPath -match '(^|/)\.env($|\.)' -and $trackedPath -ne ".env.example") -or
        $trackedPath -match '(?i)(^|/)[^/]+\.(sqlite|sqlite-wal|sqlite-shm|dpapi|secret|pem|key|p12|pfx)$') {
        throw ("Blocked tracked local or sensitive path: {0}" -f $trackedPath)
    }
}

$cscPath = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path -LiteralPath $cscPath -PathType Leaf)) {
    throw "Built-in Windows .NET Framework csc.exe was not found at $cscPath."
}

$outputRoot = if ([IO.Path]::IsPathRooted($OutputDirectory)) {
    [IO.Path]::GetFullPath($OutputDirectory)
} else {
    [IO.Path]::GetFullPath((Join-Path (Get-Location).Path $OutputDirectory))
}
New-Item -ItemType Directory -Path $outputRoot -Force | Out-Null

$packageName = "InventoryOps-Portable-Windows-x64"
$zipPath = Join-Path $outputRoot ($packageName + ".zip")
$checksumPath = $zipPath + ".sha256"

$stage = Join-Path ([IO.Path]::GetTempPath()) ("inventoryops-portable-" + [guid]::NewGuid().ToString("N"))
$sourceArchive = Join-Path $stage "source.zip"
$sourceRoot = Join-Path $stage "source"
$packageRoot = Join-Path $stage $packageName
$appRoot = Join-Path $packageRoot "app"
$runtimeRoot = Join-Path $packageRoot "runtime"
$toolsRoot = Join-Path $packageRoot "tools"
$nodePackage = Join-Path $stage "node-v24.24.0-win-x64.zip"
$nodeStage = Join-Path $stage "node-stage"
$webview2Package = Join-Path $stage "webview2.zip"
$webview2Stage = Join-Path $stage "webview2"
$stagedZip = Join-Path $stage ($packageName + ".zip")

try {
    New-Item -ItemType Directory -Path $sourceRoot, $appRoot, $runtimeRoot, $toolsRoot, $nodeStage, $webview2Stage -Force | Out-Null

    Write-Host ("Exporting tracked sources from commit {0}..." -f $commit) -ForegroundColor Cyan
    & $git.Source -C $repositoryRoot archive --format=zip "--prefix=InventoryOps/" "--output=$sourceArchive" HEAD
    if ($LASTEXITCODE -ne 0) { throw "git archive failed." }
    Expand-Archive -LiteralPath $sourceArchive -DestinationPath $sourceRoot -Force
    $archiveRoot = Join-Path $sourceRoot "InventoryOps"
    if (-not (Test-Path -LiteralPath $archiveRoot -PathType Container)) {
        throw "Source archive is missing InventoryOps/ root folder."
    }

    $appPayload = @(
        "package.json",
        "app.mjs",
        "inventory.mjs",
        "barcode.mjs",
        "traceability.mjs",
        "warehouse.mjs",
        "procurement.mjs",
        "forecasting.mjs",
        "optimization.mjs",
        "simulator.mjs",
        "integrations.mjs",
        "planning.mjs",
        "portfolio.mjs",
        "reports.mjs",
        "backup.mjs",
        "demo.mjs",
        "ui.mjs",
        "views.mjs",
        "views-ops.mjs",
        "theme-init.js",
        "client.js",
        "i18n.js",
        "favicon.svg",
        "style.css",
        "schema.sql",
        "README.md",
        "ARCHITECTURE.md"
    )
    foreach ($file in $appPayload) {
        $src = Join-Path $archiveRoot $file
        if (-not (Test-Path -LiteralPath $src -PathType Leaf)) {
            throw ("Missing required application payload: {0}" -f $file)
        }
        Copy-Item -LiteralPath $src -Destination (Join-Path $appRoot $file) -Force
    }

    foreach ($forbidden in @("AGENTS.md", "DESIGN.md", "PORTFOLIO_GUIDE.md", "PROJECT_PLAN.md", "TASKS.md", ".github")) {
        if (Test-Path -LiteralPath (Join-Path $appRoot $forbidden)) {
            throw ("Forbidden internal development artifact found in portable payload: {0}" -f $forbidden)
        }
    }

    Get-VerifiedFile -Url $nodeUrl -Destination $nodePackage -ExpectedSha256 $nodeSha256 -LocalCachePath $NodeZipPath
    Expand-Archive -LiteralPath $nodePackage -DestinationPath $nodeStage -Force
    $nodeExtracted = Join-Path $nodeStage ("node-v{0}-win-x64" -f $nodeVersion)
    foreach ($runtimeFile in @("node.exe", "LICENSE")) {
        $src = Join-Path $nodeExtracted $runtimeFile
        if (-not (Test-Path -LiteralPath $src -PathType Leaf)) {
            throw ("Missing runtime file in Node archive: {0}" -f $runtimeFile)
        }
        Copy-Item -LiteralPath $src -Destination (Join-Path $runtimeRoot $runtimeFile) -Force
    }

    # Verify bundled Node 24 runtime executes cleanly
    $bundledNode = Join-Path $runtimeRoot "node.exe"
    $actualNodeVer = (& $bundledNode -v).Trim()
    if ($actualNodeVer -ne ("v" + $nodeVersion)) {
        throw ("Unexpected bundled Node version: {0}" -f $actualNodeVer)
    }

    Get-VerifiedFile -Url $webview2Url -Destination $webview2Package -ExpectedSha256 $webview2Sha256
    Expand-Archive -LiteralPath $webview2Package -DestinationPath $webview2Stage -Force

    $wvCore = Join-Path $webview2Stage "lib\net462\Microsoft.Web.WebView2.Core.dll"
    $wvWinForms = Join-Path $webview2Stage "lib\net462\Microsoft.Web.WebView2.WinForms.dll"
    $wvLoader = Join-Path $webview2Stage "runtimes\win-x64\native\WebView2Loader.dll"
    foreach ($dll in @($wvCore, $wvWinForms, $wvLoader)) {
        if (-not (Test-Path -LiteralPath $dll -PathType Leaf)) {
            throw ("Missing WebView2 assembly in NuGet package: {0}" -f $dll)
        }
        Copy-Item -LiteralPath $dll -Destination $packageRoot -Force
    }

    Write-Host "Compiling native InventoryOps.exe desktop launcher (WebView2 + Windows 11 tray)..." -ForegroundColor Cyan
    $launcherSource = Join-Path $archiveRoot "launcher\Program.cs"
    $launcherManifest = Join-Path $archiveRoot "launcher\app.manifest"
    $launcherExe = Join-Path $packageRoot "InventoryOps.exe"
    $wvCoreRef = Join-Path $packageRoot "Microsoft.Web.WebView2.Core.dll"
    $wvWinFormsRef = Join-Path $packageRoot "Microsoft.Web.WebView2.WinForms.dll"
    $launcherIcon = Join-Path $archiveRoot "launcher\InventoryOps.ico"
    $cscArgs = @(
        "/nologo",
        "/target:winexe",
        "/platform:x64",
        "/optimize+",
        "/win32manifest:$launcherManifest",
        "/out:$launcherExe",
        "/r:System.dll",
        "/r:System.Core.dll",
        "/r:System.Drawing.dll",
        "/r:System.Security.dll",
        "/r:System.Windows.Forms.dll",
        "/r:System.Web.Extensions.dll",
        "/r:$wvCoreRef",
        "/r:$wvWinFormsRef"
    )
    if (Test-Path -LiteralPath $launcherIcon -PathType Leaf) {
        $cscArgs += "/win32icon:$launcherIcon"
    }
    $cscArgs += $launcherSource
    Invoke-Checked -FilePath $cscPath -ArgumentList $cscArgs -Description "InventoryOps.exe compilation"

    $readmeLines = @(
        "InventoryOps - Distribucion Portable para Windows x64",
        "=====================================================",
        "Commit: $commit",
        "Runtime incluido: Node.js v$nodeVersion (Windows x64) + SQLite integrado (node:sqlite) + WebView2",
        "Dependencias npm externas: 0 (100% autocontenido)",
        "",
        "Como ejecutar:",
        "  1. Extrae el archivo ZIP completo en la carpeta que prefieras.",
        "  2. Haz doble clic en InventoryOps.exe.",
        "  3. InventoryOps abre su propia ventana de escritorio y coloca su icono en la bandeja de Windows.",
        "",
        "Separacion de datos:",
        "  La base de datos SQLite, configuracion, respaldos, credenciales DPAPI y registros se guardan",
        "  fuera de esta carpeta en %LOCALAPPDATA%\InventoryOps (o mediante --data-dir).",
        "  Actualizar el paquete portable consiste en reemplazar esta carpeta sin perder tus datos.",
        "",
        "Acceso remoto opcional (Cloudflare Quick Tunnel):",
        "  Desactivado por defecto (solo 127.0.0.1). Coloca un binario firmado de cloudflared.exe en tools\",
        "  o instalalo en el sistema, y usa el menu de bandeja -> Acceso remoto (Cloudflare) para abrir",
        "  un tunel HTTPS protegido con una clave criptografica de 256 bits + inicio de sesion normal.",
        "",
        "Verificacion de integridad y aviso de Windows SmartScreen:",
        "  InventoryOps.exe es una distribucion de codigo abierto sin certificado comercial de firma de codigo,",
        "  por lo que Windows Defender SmartScreen puede mostrar un aviso en el primer inicio ('Mas informacion'",
        "  -> 'Ejecutar de todas formas'). Verifica siempre el archivo .sha256 de la release oficial en GitHub",
        "  antes de ejecutarlo (PowerShell: Get-FileHash InventoryOps-Portable-Windows-x64.zip -Algorithm SHA256)."
    )
    [IO.File]::WriteAllLines((Join-Path $packageRoot "README-PORTABLE.txt"), $readmeLines, [Text.Encoding]::UTF8)

    # Enforce Windows MAX_PATH safety (<= 155 relative characters)
    $maxRel = 0
    $worstPath = ""
    foreach ($item in Get-ChildItem -LiteralPath $packageRoot -Recurse -Force) {
        $rel = $item.FullName.Substring($packageRoot.Length + 1)
        if ($rel.Length -gt $maxRel) {
            $maxRel = $rel.Length
            $worstPath = $rel
        }
    }
    Write-Host ("Max relative path length in portable bundle: {0} chars" -f $maxRel) -ForegroundColor Cyan
    if ($maxRel -gt 155) {
        throw ("Portable bundle contains a relative path longer than 155 chars ({0}): {1}" -f $maxRel, $worstPath)
    }

    Write-Host ("Creating portable archive {0}..." -f $zipPath) -ForegroundColor Cyan
    Compress-Archive -Path $packageRoot -DestinationPath $stagedZip -CompressionLevel Optimal -Force
    Move-Item -LiteralPath $stagedZip -Destination $zipPath -Force

    $zipHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    [IO.File]::WriteAllText($checksumPath, ("{0}  {1}`n" -f $zipHash, [IO.Path]::GetFileName($zipPath)), [Text.Encoding]::ASCII)

    $metadata = [ordered]@{
        product = "InventoryOps"
        commit = $commit
        built_at_utc = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
        embedded_node = $nodeVersion
        zip_file = [IO.Path]::GetFileName($zipPath)
        sha256 = $zipHash
        size_bytes = (Get-Item -LiteralPath $zipPath).Length
        max_relative_path_length = $maxRel
    }
    [IO.File]::WriteAllText((Join-Path $outputRoot "build-metadata.json"), ($metadata | ConvertTo-Json -Depth 4) + [Environment]::NewLine, (New-Object System.Text.UTF8Encoding($false)))

    Write-Host ("Portable ZIP built successfully: {0}" -f $zipPath) -ForegroundColor Green
    Write-Host ("SHA-256: {0}" -f $zipHash) -ForegroundColor Green
} finally {
    if (Test-Path -LiteralPath $stage) {
        Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
    }
}
