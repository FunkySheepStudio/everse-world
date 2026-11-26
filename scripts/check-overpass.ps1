$ErrorActionPreference = 'Stop'
$query = '[out:json][timeout:25];(way["building"](44.610,4.380,44.630,4.400);relation["building"](44.610,4.380,44.630,4.400););out ids;'
$uri = 'http://127.0.0.1:12345/api/interpreter?data=' + [uri]::EscapeDataString($query)
$response = Invoke-RestMethod -Uri $uri -TimeoutSec 60
if (-not $response.elements) {
    throw 'Overpass responded, but returned no buildings in the Aubenas test area.'
}
$ways = @($response.elements | Where-Object type -eq 'way').Count
$relations = @($response.elements | Where-Object type -eq 'relation').Count
Write-Output "Local Overpass is responding. Aubenas test area: $ways building ways, $relations building relations."
