# pairs.csv dagi har juft uchun WB marshrutini ochib, qabul qilinsa screenshot oladi.
param([string]$Pairs, [string]$Dir)
$adb = "D:\SDK\platform-tools\adb.exe"
$d = @("-s", "AS7J6R4206008762")
New-Item -ItemType Directory -Force $Dir | Out-Null
$csv = Join-Path $Dir "views.csv"
"file,from_lat,from_lng,to_lat,to_lng" | Set-Content $csv -Encoding utf8
$n = 0
foreach ($p in (Import-Csv $Pairs)) {
    $q = "from=$($p.from_lat),$($p.from_lng)&to=$($p.to_lat),$($p.to_lng)"
    & $adb @d shell input keyevent 4 | Out-Null
    Start-Sleep 2
    & $adb @d shell am start -a android.intent.action.VIEW -d "'wb-taxi://ride?$q'" uz.wildberries.taxi.client | Out-Null
    Start-Sleep 9
    & $adb @d shell uiautomator dump /sdcard/ui.xml 2>$null | Out-Null
    $ok = ((& $adb @d shell cat /sdcard/ui.xml) -join "") -match "Request Ride"
    Write-Output ("{0}  -> {1}" -f $q, $(if ($ok) { "QABUL" } else { "rad" }))
    if (-not $ok) { continue }
    $n++
    $f = "{0:D2}.png" -f $n
    & $adb @d shell screencap -p /sdcard/wb.png
    & $adb @d pull /sdcard/wb.png (Join-Path $Dir $f) | Out-Null
    "$f,$($p.from_lat),$($p.from_lng),$($p.to_lat),$($p.to_lng)" | Add-Content $csv -Encoding utf8
}
Write-Output "TAYYOR: $n ta ko'rinish"
