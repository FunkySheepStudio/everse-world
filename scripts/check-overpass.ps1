$ErrorActionPreference = 'Stop'
$zones = @(
    @{ Name = 'Aubenas'; Bbox = '44.610,4.380,44.630,4.400' },
    @{ Name = 'Port Camargue'; Bbox = '43.515,4.120,43.530,4.135' }
)
foreach ($zone in $zones) {
    $bbox = $zone.Bbox
    $query = "[out:json][timeout:25];(way[""building""]($bbox);relation[""building""]($bbox););out ids;"
    $uri = 'http://127.0.0.1:12345/api/interpreter?data=' + [uri]::EscapeDataString($query)
    $response = Invoke-RestMethod -Uri $uri -TimeoutSec 60
    if (-not $response.elements) {
        throw "Overpass responded, but returned no buildings in the $($zone.Name) test area. If this zone was added after the first import, re-import the database (see README)."
    }
    $ways = @($response.elements | Where-Object type -eq 'way').Count
    $relations = @($response.elements | Where-Object type -eq 'relation').Count
    Write-Output "Local Overpass is responding. $($zone.Name) test area: $ways building ways, $relations building relations."
}
