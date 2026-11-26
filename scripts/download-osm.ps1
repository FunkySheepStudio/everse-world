$ErrorActionPreference = 'Stop'
$directory = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\data\overpass'))
New-Item -ItemType Directory -Force -Path $directory | Out-Null
$file = Join-Path $directory 'rhone-alpes-latest.osm.pbf'

if ((Test-Path $file) -and (Get-Item $file).Length -ge 100MB) {
    Write-Output 'A regional OSM extract already exists; keeping it for the local Overpass import.'
    exit 0
}

$url = 'https://download.geofabrik.de/europe/france/rhone-alpes/rhone-alpes-latest.osm.pbf'
& curl.exe --fail --location --retry 20 --retry-all-errors --retry-delay 3 --connect-timeout 30 --continue-at - --output $file $url
if ($LASTEXITCODE -ne 0) {
    throw "OSM extract download failed with curl exit code $LASTEXITCODE."
}
if ((Get-Item $file).Length -lt 100MB) {
    throw 'The downloaded OSM extract is unexpectedly small; refusing to import a partial file.'
}
Write-Output "Downloaded OSM extract to $file"
