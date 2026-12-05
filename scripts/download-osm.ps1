$ErrorActionPreference = 'Stop'
$directory = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\data\overpass'))
New-Item -ItemType Directory -Force -Path $directory | Out-Null
$regions = @(
    @{ File = 'rhone-alpes-latest.osm.pbf'; Url = 'https://download.geofabrik.de/europe/france/rhone-alpes/rhone-alpes-latest.osm.pbf'; Zone = 'Aubenas' },
    @{ File = 'languedoc-roussillon-latest.osm.pbf'; Url = 'https://download.geofabrik.de/europe/france/languedoc-roussillon/languedoc-roussillon-latest.osm.pbf'; Zone = 'Port Camargue' }
)

foreach ($region in $regions) {
    $file = Join-Path $directory $region.File
    if ((Test-Path $file) -and (Get-Item $file).Length -ge 100MB) {
        Write-Output "A regional OSM extract for $($region.Zone) already exists; keeping it for the local Overpass import."
        continue
    }
    & curl.exe --fail --location --retry 20 --retry-all-errors --retry-delay 3 --connect-timeout 30 --continue-at - --output $file $region.Url
    if ($LASTEXITCODE -ne 0) {
        throw "OSM extract download for $($region.Zone) failed with curl exit code $LASTEXITCODE."
    }
    if ((Get-Item $file).Length -lt 100MB) {
        throw "The downloaded OSM extract for $($region.Zone) is unexpectedly small; refusing to import a partial file."
    }
    Write-Output "Downloaded OSM extract to $file"
}
