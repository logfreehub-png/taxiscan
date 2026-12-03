# WB Taxi: shahar markazidan 16 yo'nalish bo'yicha marshrut ochib, qabul qilingan
# ko'rinishlarni screenshot qiladi. Natija: <out>\<city>\NN.png va views.csv
param(
    [string]$City, [double]$Lat, [double]$Lng, [string]$Out,
    [double[]]$Dists = @(5, 9, 14, 20)
)
$adb = "D:\SDK\platform-tools\adb.exe"
$d = @("-s", "AS7J6R4206008762")
$dir = Join-Path $Out $City
New-Item -ItemType Directory -Force $dir | Out-Null
$csv = Join-Path $dir "views.csv"
"file,from_lat,from_lng,to_lat,to_lng" | Set-Content $csv -Encoding utf8
$inv = [System.Globalization.CultureInfo]::InvariantCulture
$n = 0
for ($k = 0; $k -lt 16; $k++) {
    $ang = $k * [Math]::PI / 8
    foreach ($km in $Dists) {
        $tl = $Lat + ($km / 111.0) * [Math]::Cos($ang)
        $tg = $Lng + ($km / (111.0 * [Math]::Cos($Lat * [Math]::PI / 180))) * [Math]::Sin($ang)
        $q = [string]::Format($inv, "from={0:F5},{1:F5}&to={2:F5},{3:F5}", $Lat, $Lng, $tl, $tg)
        & $adb @d shell input keyevent 4 | Out-Null
        Start-Sleep 2
        & $adb @d shell am start -a android.intent.action.VIEW -d "'wb-taxi://ride?$q'" uz.wildberries.taxi.client | Out-Null
        Start-Sleep 9
        & $adb @d shell uiautomator dump /sdcard/ui.xml 2>$null | Out-Null
        $xml = (& $adb @d shell cat /sdcard/ui.xml) -join ""
        $ok = $xml -match "Request Ride"
        Write-Output ("{0,2} {1,5}km  {2}  -> {3}" -f $k, $km, $q, $(if ($ok) { "QABUL" } else { "rad" }))
        if (-not $ok) { break }
        $n++
        $f = "{0:D2}.png" -f $n
        & $adb @d shell screencap -p /sdcard/wb.png
        & $adb @d pull /sdcard/wb.png (Join-Path $dir $f) | Out-Null
        [string]::Format($inv, "{0},{1:F5},{2:F5},{3:F5},{4:F5}", $f, $Lat, $Lng, $tl, $tg) | Add-Content $csv -Encoding utf8
    }
}
Write-Output "TAYYOR: $n ta ko'rinish"
