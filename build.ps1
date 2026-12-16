# Builds dist\glbviewer.exe. Needs Node.js and the .NET SDK.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
function Assert-Ok { if ($LASTEXITCODE) { throw "exit code $LASTEXITCODE" } }

npm.cmd install --no-audit --no-fund; Assert-Ok
npm.cmd run build; Assert-Ok
$libs = 'node_modules\three\examples\jsm\libs'
New-Item -ItemType Directory -Force web\libs\draco, web\libs\basis, web\libs\pdf | Out-Null
Copy-Item "$libs\draco\gltf\*" web\libs\draco -Recurse -Force
Copy-Item "$libs\basis\basis_transcoder.*" web\libs\basis -Force

$pdf = 'node_modules\pdfjs-dist'
Copy-Item "$pdf\cmaps", "$pdf\standard_fonts", "$pdf\wasm", "$pdf\iccs" web\libs\pdf -Recurse -Force
# .js instead of .mjs: the MIME type of .mjs depends on the registry of the machine
Copy-Item "$pdf\build\pdf.worker.min.mjs" web\libs\pdf\pdf.worker.js -Force

$dotnet = "$env:ProgramFiles\dotnet\dotnet.exe"
if (Test-Path dist) { Remove-Item dist -Recurse -Force }
& $dotnet publish glbviewer.csproj -c Release -o dist --nologo; Assert-Ok
Remove-Item dist\*.xml, dist\runtimes\win-x86, dist\runtimes\win-arm64, dist\Microsoft.Web.WebView2.Wpf.dll -Recurse -Force -ErrorAction SilentlyContinue
"{0:N1} MB in dist" -f ((Get-ChildItem dist -Recurse -File | Measure-Object Length -Sum).Sum / 1MB)
