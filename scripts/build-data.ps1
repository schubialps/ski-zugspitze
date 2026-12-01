# Baut data/ski-data.js aus data/osm_raw.json + Hoehendaten (Open-Meteo, Copernicus DEM 90 m).
# Aufruf: powershell -NoProfile -File scripts\build-data.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$raw  = Get-Content "$root\data\osm_raw.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$inv  = [Globalization.CultureInfo]::InvariantCulture

function Get-Dist($a, $b) {
    $r = 6371000.0; $k = [Math]::PI / 180
    $dLat = ($b[1] - $a[1]) * $k; $dLon = ($b[0] - $a[0]) * $k
    $h = [Math]::Pow([Math]::Sin($dLat/2),2) + [Math]::Cos($a[1]*$k)*[Math]::Cos($b[1]*$k)*[Math]::Pow([Math]::Sin($dLon/2),2)
    return 2 * $r * [Math]::Asin([Math]::Sqrt($h))
}

# Linie auf maximal $step Meter Abstand verdichten, Punkte als [lon,lat]
function Get-Dense($pts, $step) {
    $out = New-Object System.Collections.Generic.List[object]
    $out.Add($pts[0])
    for ($i = 1; $i -lt $pts.Count; $i++) {
        $a = $pts[$i-1]; $b = $pts[$i]
        $n = [Math]::Max(1, [Math]::Ceiling((Get-Dist $a $b) / $step))
        for ($k = 1; $k -le $n; $k++) {
            $t = $k / $n
            $out.Add(@(($a[0] + ($b[0]-$a[0])*$t), ($a[1] + ($b[1]-$a[1])*$t)))
        }
    }
    return ,$out
}

$cache = @{}
$cacheFile = "$root\data\ele-cache.json"
if (Test-Path $cacheFile) {
    (Get-Content $cacheFile -Raw | ConvertFrom-Json).PSObject.Properties | ForEach-Object { $cache[$_.Name] = [double]$_.Value }
}
function Get-Elevations($points) {
    $need = @($points | Where-Object { -not $cache.ContainsKey(("{0:N5},{1:N5}" -f $_[1], $_[0])) })
    for ($i = 0; $i -lt $need.Count; $i += 100) {
        $chunk = $need[$i..([Math]::Min($i+99, $need.Count-1))]
        $lat = ($chunk | ForEach-Object { $_[1].ToString('0.00000', $inv) }) -join ','
        $lon = ($chunk | ForEach-Object { $_[0].ToString('0.00000', $inv) }) -join ','
        $res = $null
        for ($try = 1; $try -le 6 -and -not $res; $try++) {
            try { $res = Invoke-RestMethod "https://api.open-meteo.com/v1/elevation?latitude=$lat&longitude=$lon" -TimeoutSec 60 }
            catch { Write-Host "  API-Fehler, warte..."; Start-Sleep -Seconds (20 * $try) }
        }
        if (-not $res) { $cache | ConvertTo-Json | Set-Content $cacheFile -Encoding UTF8; throw "Hoehen-API nicht erreichbar (Cache gespeichert, einfach erneut starten)" }
        for ($j = 0; $j -lt $chunk.Count; $j++) {
            $cache[("{0:N5},{1:N5}" -f $chunk[$j][1], $chunk[$j][0])] = [double]$res.elevation[$j]
        }
        $cache | ConvertTo-Json | Set-Content $cacheFile -Encoding UTF8
        Start-Sleep -Milliseconds 1500
    }
    return @($points | ForEach-Object { $cache[("{0:N5},{1:N5}" -f $_[1], $_[0])] })
}

$diffMap = @{ novice='easy'; easy='easy'; intermediate='intermediate'; advanced='advanced'; extreme='advanced'; freeride='freeride' }

$pistes = New-Object System.Collections.Generic.List[object]
# Geschlossene Linien sind Pistenflaechen (Umrisse), keine Abfahrten -> auslassen
$ways = @($raw.elements | Where-Object { $_.tags.'piste:type' -eq 'downhill' -and $_.geometry.Count -ge 2 -and
    -not ($_.geometry[0].lat -eq $_.geometry[-1].lat -and $_.geometry[0].lon -eq $_.geometry[-1].lon) })
$idx = 0
foreach ($w in $ways) {
    $idx++
    Write-Host ("Piste {0}/{1}: {2}" -f $idx, $ways.Count, $w.tags.name)
    $pts = @($w.geometry | ForEach-Object { ,@([double]$_.lon, [double]$_.lat) })
    $dense = Get-Dense $pts 40
    $ele = Get-Elevations $dense
    # Richtung: talwaerts
    if ($ele[0] -lt $ele[$ele.Count-1]) { $dense.Reverse(); [Array]::Reverse($ele) }
    # Entfernung entlang der Linie
    $dist = New-Object 'double[]' $dense.Count
    for ($i = 1; $i -lt $dense.Count; $i++) { $dist[$i] = $dist[$i-1] + (Get-Dist $dense[$i-1] $dense[$i]) }
    $len = $dist[$dist.Length-1]
    if ($len -lt 30) { continue }
    # Hoehe glaetten (gleitender Mittelwert +-1 Punkt), DEM ist grob (~90 m)
    $sm = New-Object 'double[]' $ele.Count
    for ($i = 0; $i -lt $ele.Count; $i++) {
        $a = [Math]::Max(0,$i-1); $b = [Math]::Min($ele.Count-1,$i+1); $s = 0
        for ($k = $a; $k -le $b; $k++) { $s += $ele[$k] }
        $sm[$i] = $s / ($b-$a+1)
    }
    # Steilheit ueber Fenster >= 120 m
    $maxSlope = 0.0
    for ($i = 0; $i -lt $dense.Count; $i++) {
        $j = $i + 1
        while ($j -lt $dense.Count-1 -and ($dist[$j]-$dist[$i]) -lt 120) { $j++ }
        $dd = $dist[$j] - $dist[$i]
        if ($j -gt $i -and $dd -ge 60) {
            $drop = $sm[$i] - $sm[$j]
            $deg = [Math]::Atan([Math]::Abs($drop) / $dd) * 180 / [Math]::PI
            if ($deg -gt $maxSlope) { $maxSlope = $deg }
        }
    }
    $top = $ele[0]; $bot = $ele[$ele.Count-1]
    $drop = [Math]::Max(0, $top - $bot)
    $avg = if ($len -gt 0) { [Math]::Atan($drop / $len) * 180 / [Math]::PI } else { 0 }
    # Profil auf ~40 Punkte reduzieren
    $stepP = [Math]::Max(1, [Math]::Floor($dense.Count / 40))
    $profile = @()
    for ($i = 0; $i -lt $dense.Count; $i += $stepP) { $profile += ,@([Math]::Round($dist[$i]), [Math]::Round($sm[$i])) }
    $profile += ,@([Math]::Round($len), [Math]::Round($sm[$sm.Count-1]))
    $d = $diffMap[[string]$w.tags.'piste:difficulty']; if (-not $d) { $d = 'unknown' }
    $name = $w.tags.name; if (-not $name) { $name = $w.tags.'piste:name' }; if (-not $name) { $name = $w.tags.ref }; if (-not $name) { $name = 'Piste' }
    $pistes.Add([ordered]@{
        type='Feature'
        properties=[ordered]@{
            id=$w.id; name=$name; ref=$w.tags.ref; difficulty=$d
            length=[Math]::Round($len); drop=[Math]::Round($drop); top=[Math]::Round($top); bottom=[Math]::Round($bot)
            avgSlope=[Math]::Round($avg,1); maxSlope=[Math]::Round($maxSlope,1)
            lit=($w.tags.'piste:lit' -eq 'yes'); grooming=$w.tags.'piste:grooming'
            profile=$profile
        }
        geometry=[ordered]@{ type='LineString'; coordinates=@($dense | ForEach-Object { ,@([Math]::Round($_[0],6), [Math]::Round($_[1],6)) }) }
    })
}

# Lifte
$liftTypes = 'cable_car','gondola','chair_lift','mixed_lift','t-bar','j-bar','platter','drag_lift','rope_tow','magic_carpet'
$labels = @{ cable_car='Pendelbahn'; gondola='Gondelbahn'; chair_lift='Sesselbahn'; mixed_lift='Kombibahn'; 'drag_lift'='Schlepplift'; 't-bar'='Schlepplift (Anker)'; 'j-bar'='Schlepplift (Bügel)'; platter='Tellerlift'; rope_tow='Seillift'; magic_carpet='Zauberteppich' }
$lifts = New-Object System.Collections.Generic.List[object]
$lw = @($raw.elements | Where-Object { $liftTypes -contains $_.tags.aerialway -and $_.geometry.Count -ge 2 })
$idx = 0
foreach ($w in $lw) {
    $idx++
    $pts = @($w.geometry | ForEach-Object { ,@([double]$_.lon, [double]$_.lat) })
    $ends = @($pts[0], $pts[$pts.Count-1])
    $e = Get-Elevations $ends
    if ($e[0] -gt $e[1]) { [Array]::Reverse($pts); $e = @($e[1], $e[0]) }
    $len = 0.0; for ($i = 1; $i -lt $pts.Count; $i++) { $len += Get-Dist $pts[$i-1] $pts[$i] }
    $name = $w.tags.name; if (-not $name) { $name = 'Lift' }
    Write-Host ("Lift {0}/{1}: {2}" -f $idx, $lw.Count, $name)
    $lifts.Add([ordered]@{
        type='Feature'
        properties=[ordered]@{
            id=$w.id; name=$name; kind=$w.tags.aerialway; kindLabel=$labels[[string]$w.tags.aerialway]
            length=[Math]::Round($len); bottom=[Math]::Round($e[0]); top=[Math]::Round($e[1]); rise=[Math]::Round($e[1]-$e[0])
            capacity=$w.tags.'aerialway:capacity'; duration=$w.tags.'aerialway:duration'; occupancy=$w.tags.'aerialway:occupancy'
            heating=$w.tags.'aerialway:heating'; bubble=$w.tags.'aerialway:bubble'
        }
        geometry=[ordered]@{ type='LineString'; coordinates=@($pts | ForEach-Object { ,@([Math]::Round($_[0],6), [Math]::Round($_[1],6)) }) }
    })
}

$data = [ordered]@{
    generated = (Get-Date -Format 'yyyy-MM-dd')
    source    = 'OpenStreetMap-Mitwirkende (ODbL); Hoehen: Copernicus DEM via Open-Meteo'
    pistes    = [ordered]@{ type='FeatureCollection'; features=$pistes }
    lifts     = [ordered]@{ type='FeatureCollection'; features=$lifts }
}
$json = $data | ConvertTo-Json -Depth 12 -Compress
[IO.File]::WriteAllText("$root\data\ski-data.js", "window.SKI_DATA = $json;", (New-Object Text.UTF8Encoding $false))
Write-Host ("Fertig: {0} Pisten, {1} Lifte" -f $pistes.Count, $lifts.Count)
