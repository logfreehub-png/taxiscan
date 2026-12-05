import React, { forwardRef, useImperativeHandle, useMemo, useRef } from "react";
import { StyleProp, ViewStyle } from "react-native";
import { WebView } from "react-native-webview";

const TASHKENT = { lat: 41.311, lng: 69.279 };

export interface MapMarker {
  lat: number;
  lng: number;
  type?: "start" | "end" | "stop";
  /** Pin markazida ko'rsatiladigan harf (masalan "A" / "B" / "C") */
  label?: string;
}

export interface MapRoute {
  id: number;
  coords: [number, number][]; // [lat, lng] juftliklar
  color?: string;
  selected?: boolean;
}

export interface MapZone {
  id: number;
  name?: string;
  rings: [number, number][][];
  highlighted?: boolean;
  color?: string;
}

/** Taksi xizmati ishlamaydigan hudud (WB Taxi uslubidagi qizil zona). */
export interface MapRestrictedZone {
  brand: string;
  label?: string;
  /** Xizmat hududi — qizil qatlamdagi "teshiklar", [lat, lng] */
  areas: [number, number][][];
  /** Har bir area qaysi shaharga tegishli (areas tartibida) — marshrut bitta shahar ichida */
  cities?: string[];
  /** Hudud ichidagi ishlamaydigan zonalar — qizil bo'lib chiziladi */
  exclusions: [number, number][][];
  /** Qizil zona chiziladigan davlat chegarasi (O'zbekiston); birinchisi — asosiy hudud */
  country?: [number, number][][];
}

export interface MapWebViewHandle {
  /** Xaritani berilgan koordinataga markazlash */
  recenter: (lat: number, lng: number, zoom?: number) => void;
  /** Oldindan ko'rish marshruti (kulrang chiziq) — xaritani qayta yuklamasdan; null — o'chirish */
  setPreviewRoute: (coords: [number, number][] | null) => void;
}

interface Props {
  mode: "picker" | "route" | "zones";
  isDark?: boolean;
  center?: { lat: number; lng: number } | null;
  zoom?: number;
  markers?: MapMarker[];
  routes?: MapRoute[];
  zones?: MapZone[];
  restricted?: MapRestrictedZone[];
  userLoc?: { lat: number; lng: number } | null;
  onCenterChange?: (lat: number, lng: number) => void;
  onRoutePress?: (id: number) => void;
  onZonePress?: (id: number) => void;
  /** picker: markaziy pinni ilova o'zi chizadi (xaritaning pini yashiriladi, markaz baribir uzatiladi) */
  hideCenterPin?: boolean;
  /** picker: xarita surila boshlaganda (pinni ko'tarish uchun) */
  onMoveStart?: () => void;
  /** route: A va oxirgi manzil (B) ustida "O'zgartirish" pufakchasi — xarita yaqinlashtirilganda chiqadi */
  /** "start" — A; raqam — manzil indeksi (B = 0, C = 1, ...) */
  onEditPoint?: (target: "start" | number) => void;
  style?: StyleProp<ViewStyle>;
}

function buildHtml(props: Props): string {
  const { mode, isDark, center, zoom = 15, markers = [], routes = [], zones = [], restricted = [], userLoc = null } = props;
  const c = center || TASHKENT;
  // Kalitsiz (tekin) OpenStreetMap plitkalari. Qorong'i rejimda CSS filtr bilan
  // xaritani qoraytiramiz — CartoCDN endi API kalit talab qiladi ("API KEY REQUIRED").
  const tiles = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";

  const markersJson = JSON.stringify(markers);
  const routesJson = JSON.stringify(routes);
  const zonesJson = JSON.stringify(zones);
  const restrictedJson = JSON.stringify(restricted);

  const pinOuter = isDark ? "#FFCC00" : "#0F1216";
  const pinInner = isDark ? "#FFFFFF" : "#FFCC00";
  const pinCore = isDark ? "#FFCC00" : "#0F1216";

  // Markaziy statik pin — picker rejimida yo'l chizig'i bo'lmaganda ko'rinadi. Boshlanish (A)
  // markeri bo'lsa dublikat bo'lmasligi uchun ko'rsatilmaydi; boshqa markerlar (B, C) xalaqit bermaydi.
  // hideCenterPin — pinni ilova chizadi: markerlar (A) bo'lsa ham markaz uzatiladi
  const emitCenter =
    mode === "picker" && routes.length === 0 &&
    (!!props.hideCenterPin || !markers.some((m) => m.type === "start"));
  const showCenterPin = emitCenter && !props.hideCenterPin;
  const editable = mode === "route" && !!props.onEditPoint;

  const pinHtml = showCenterPin
    ? `<div id="pin">
         <svg width="42" height="54" viewBox="0 0 40 52" xmlns="http://www.w3.org/2000/svg">
           <path d="M20 0C9 0 0 9 0 20c0 14 20 32 20 32s20-18 20-32C40 9 31 0 20 0z" fill="${pinOuter}"/>
           <circle cx="20" cy="20" r="13" fill="${pinInner}"/>
           <circle cx="20" cy="20" r="5" fill="${pinCore}"/>
         </svg>
         <div id="pin-shadow"></div>
       </div>`
    : "";

  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>
  html, body, #map { height: 100%; margin: 0; padding: 0; background: ${isDark ? "#0A0D11" : "#e8eaed"}; touch-action: auto; }
  .leaflet-control-attribution { display: none; }
  .leaflet-container { background: ${isDark ? "#0A0D11" : "#e8eaed"}; }
  ${isDark
    ? `.leaflet-tile {
         /* OSM plitkalarini "Dark Matter" uslubiga yaqin — neytral, mu'tadil qora xaritaga aylantiradi.
            saturate(0.5) ranglarni bosadi (suv/parklar g'alati chiqmaydi), brightness/contrast qoraytiradi. */
         filter: invert(1) hue-rotate(180deg) brightness(0.88) contrast(0.92) saturate(0.5) sepia(0.08);
       }`
    : ""}
  #pin {
    position: fixed; left: 50%; top: 50%;
    transform: translate(-50%, -100%);
    margin-top: 6px; z-index: 1000; pointer-events: none;
    filter: drop-shadow(0 6px 10px rgba(0,0,0,.5));
  }
  #pin-shadow {
    position: absolute; left: 50%; bottom: -4px; transform: translateX(-50%);
    width: 16px; height: 6px; background: rgba(0,0,0,.35); border-radius: 50%;
  }
  .tn-dot {
    border-radius: 50%; border: 3px solid #fff;
    box-shadow: 0 2px 8px rgba(0,0,0,.5);
  }
  .tn-zone-label {
    background: transparent; border: 0; box-shadow: none;
    color: ${isDark ? "#F3F5F7" : "#0F1216"};
    font-weight: 800; font-size: 11px;
    text-shadow: 0 1px 3px ${isDark ? "rgba(0,0,0,.9)" : "rgba(255,255,255,.9)"};
  }
  .tn-zone-label::before { display: none; }
  /* B ustidagi "Manzil ›  O'zgartirish uchun bosing" pufakchasi (Yandex uslubi) */
  .tn-edit {
    position: absolute; left: 0; top: 0; width: max-content;
    display: flex; align-items: center; gap: 8px; white-space: nowrap;
    padding: 7px 12px 7px 7px; border-radius: 16px;
    background: ${isDark ? "#14181E" : "#FFFFFF"};
    box-shadow: 0 4px 14px rgba(0,0,0,.28);
    font-family: system-ui, Arial; transform: translate(-50%, -100%);
  }
  .tn-edit:after {
    content: ''; position: absolute; left: 50%; bottom: -6px; margin-left: -6px;
    border: 6px solid transparent; border-bottom: 0;
    border-top-color: ${isDark ? "#14181E" : "#FFFFFF"};
  }
  .tn-edit-ic {
    width: 30px; height: 30px; border-radius: 10px; background: #FFCC00;
    display: flex; align-items: center; justify-content: center; font-size: 16px;
  }
  .tn-edit-t { font-size: 14px; font-weight: 800; color: ${isDark ? "#F3F5F7" : "#0F1216"}; }
  .tn-edit-s { font-size: 12px; color: ${isDark ? "#94A2B0" : "#5C6772"}; }
</style>
</head>
<body>
<div id="map"></div>
${pinHtml}
<script>
  var post = function(o){ if(window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(o)); };
  var map = L.map('map', { zoomControl: false, attributionControl: false, touchZoom: true, dragging: true })
            .setView([${c.lat}, ${c.lng}], ${zoom});
  L.tileLayer('${tiles}', { subdomains: ['a','b','c'], maxZoom: 19 }).addTo(map);

  var MODE = '${mode}';
  var SHOW_PIN = ${showCenterPin ? "true" : "false"};
  var EMIT = ${emitCenter ? "true" : "false"};
  var EDITABLE = ${editable ? "true" : "false"};
  // Pufakchalar faqat shu zoomdan yaqinda ko'rinadi (Yandex kabi — uzoqdan xalaqit bermaydi)
  var EDIT_ZOOM = 13;
  var editBubbles = [];
  var markers = ${markersJson};
  var routes = ${routesJson};
  var zones = ${zonesJson};
  var restricted = ${restrictedJson};
  var userLoc = ${userLoc ? JSON.stringify(userLoc) : "null"};
  var DARK = ${isDark ? "true" : "false"};

  function makeDot(color, size){
    return L.divIcon({ className: '', iconSize: [size, size], iconAnchor: [size/2, size/2],
      html: '<div class="tn-dot" style="width:'+size+'px;height:'+size+'px;background:'+color+'"></div>' });
  }

  // Yandex uslubidagi unikal manzil pini (A, B, C...)
  function makePin(fill, letter){
    var w = 40, h = 50;
    var svg = '<svg width="'+w+'" height="'+h+'" viewBox="0 0 40 50" xmlns="http://www.w3.org/2000/svg">'
      + '<circle cx="20" cy="20" r="19" fill="rgba(255,204,0,0.25)"/>'
      + '<path d="M20 4C11.2 4 4 11.2 4 20c0 11 16 26 16 26s16-15 16-26C36 11.2 28.8 4 20 4z" fill="'+fill+'"/>'
      + '<circle cx="20" cy="20" r="12" fill="#FFFFFF"/>'
      + '<text x="20" y="25" text-anchor="middle" font-size="14" font-weight="900" fill="#0F1216" font-family="system-ui,Arial">'+(letter||'')+'</text>'
      + '</svg>';
    return L.divIcon({ className: 'tn-pin', iconSize: [w, h], iconAnchor: [w/2, h], html: svg });
  }

  // 0. Qizil zona (WB Taxi uslubi): O'zbekiston ichida xizmat hududidan tashqari hamma joy
  //    qizil (qo'shni davlatlar emas), hudud ichidagi ishlamaydigan zonalar ham qizil.
  //    Bosishni ushlamaydi.
  var RZ_STYLE = { color: '#FF5A1F', weight: 1.5, opacity: 0.9,
                   fillColor: '#E0401A', fillOpacity: DARK ? 0.28 : 0.18, interactive: false };
  var WORLD = [[36, 54], [36, 76], [47, 76], [47, 54]]; // chegara kelmasa — zaxira
  (restricted || []).forEach(function(z){
    var country = (z.country && z.country.length) ? z.country : [WORLD];
    // Asosiy hudud + xizmat hududlari teshik sifatida; eksklavlar (So'x va b.) alohida
    var parts = [[country[0]].concat(z.areas || [])];
    country.slice(1).forEach(function(r){ parts.push([r]); });
    L.polygon(parts, RZ_STYLE).addTo(map);
    (z.exclusions || []).forEach(function(ring){ L.polygon(ring, RZ_STYLE).addTo(map); });
  });

  // 1. Haqiqiy ko'cha geometriyasi yo'l chizig'ini (Polyline) chizish
  var routeBounds = [];
  if (routes && routes.length > 0) {
    routes.forEach(function(rt){
      if (!rt.coords || rt.coords.length < 2) return;
      var isSel = rt.selected;
      var line = L.polyline(rt.coords, {
        color: rt.color || (isSel ? '#FFCC00' : '#7C8491'),
        weight: isSel ? 6 : 4,
        opacity: isSel ? 0.95 : 0.5,
        dashArray: isSel ? null : '6 6',
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(map);
      line.on('click', function(){ post({ type: 'route', id: rt.id }); });
      if (isSel) {
        rt.coords.forEach(function(p){ routeBounds.push(p); });
      }
    });
  }

  // 2. Nuqtalar va pinlarni o'rnatish
  if (markers && markers.length > 0) {
    markers.forEach(function(m, idx){
      if (!m.lat || !m.lng) return;
      var fill = '#FFCC00';
      var letter = m.label || String.fromCharCode(65 + idx);
      L.marker([m.lat, m.lng], { icon: makePin(fill, letter) }).addTo(map);
      routeBounds.push([m.lat, m.lng]);
      // Har bir nuqta (A, B, C...) ustida "Qayerdan › / Manzil ›  O'zgartirish" — bosilsa tahrirlash.
      // Manzil indeksi harfdan olinadi: B -> 0, C -> 1 ...
      if (EDITABLE && (m.type === 'start' || m.type === 'stop' || m.type === 'end')) {
        var isStart = m.type === 'start';
        var target = isStart ? 'start' : (String(m.label || '').charCodeAt(0) - 66);
        var bubble = L.marker([m.lat, m.lng], {
          zIndexOffset: 2000,
          icon: L.divIcon({ className: '', iconSize: [0, 0], iconAnchor: [0, 56],
            html: '<div class="tn-edit"><div class="tn-edit-ic">' + (isStart ? '🚕' : (m.type === 'end' ? '🏁' : '📍')) + '</div><div>'
              + '<div class="tn-edit-t">' + (isStart ? 'Qayerdan ›' : 'Manzil ' + m.label + ' ›') + '</div>'
              + '<div class="tn-edit-s">O\\'zgartirish</div></div></div>' })
        });
        bubble.on('click', (function(t){ return function(){ post({ type: 'editPoint', target: t }); }; })(target));
        editBubbles.push(bubble);
      }
    });
  }

  function syncEditBubbles(){
    var show = map.getZoom() >= EDIT_ZOOM;
    editBubbles.forEach(function(b){
      if (show && !map.hasLayer(b)) b.addTo(map);
      else if (!show && map.hasLayer(b)) map.removeLayer(b);
    });
  }
  if (editBubbles.length) map.on('zoomend', syncEditBubbles);

  // 2b. Oldindan ko'rish marshruti (manzil tahrirlanayotganda) — RN dan inject qilinadi
  var previewLine = null;
  window.setPreview = function(coords){
    if (previewLine) { map.removeLayer(previewLine); previewLine = null; }
    if (coords && coords.length > 1) {
      previewLine = L.polyline(coords, { color: DARK ? '#9AA4B2' : '#7C8491', weight: 5,
        opacity: 0.9, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(map);
    }
  };

  // 3. Marshrut chizilgan bo'lsa xaritani barcha nuqtalarga moslab joylash
  //    (markaz uzatilayotganda emas — aks holda A/B nuqta o'zi siljib ketadi)
  if (routeBounds.length > 1 && !EMIT) {
    try { map.fitBounds(routeBounds, { padding: [60, 60], maxZoom: 16 }); } catch(e){}
  }
  if (editBubbles.length) syncEditBubbles();

  if (MODE === 'zones') {
    var zbounds = [];
    var selBounds = null;
    zones.forEach(function(z){
      var stroke = z.color || (z.highlighted ? '#0F1216' : (DARK ? '#8b949e' : '#5C6772'));
      var fill = z.highlighted ? '#FFCC00' : (z.color || (DARK ? '#3a4150' : '#5C6772'));
      (z.rings || []).forEach(function(ring){
        if (!ring || ring.length < 3) return;
        var poly = L.polygon(ring, {
          color: stroke,
          weight: z.highlighted ? 3 : 1.2,
          opacity: z.highlighted ? 1 : 0.6,
          fillColor: fill,
          fillOpacity: z.highlighted ? 0.45 : (DARK ? 0.18 : 0.12)
        }).addTo(map);
        poly.on('click', function(){ post({ type: 'zone', id: z.id }); });
        if (z.name) poly.bindTooltip(z.name, {
          permanent: true, direction: 'center', className: 'tn-zone-label'
        });
        ring.forEach(function(p){ zbounds.push(p); });
        if (z.highlighted) {
          if (!selBounds) selBounds = [];
          ring.forEach(function(p){ selBounds.push(p); });
        }
      });
    });

    if (userLoc) {
      L.marker([userLoc.lat, userLoc.lng], { icon: makeDot('#FF3B30', 18), zIndexOffset: 1000 })
        .addTo(map).bindTooltip('Siz shu yerda', { direction: 'top' });
    }

    if (selBounds && selBounds.length) {
      try { map.fitBounds(selBounds, { padding: [40, 40], maxZoom: 13 }); } catch(e){}
    } else if (userLoc) {
      try { map.setView([userLoc.lat, userLoc.lng], 13); } catch(e){}
    } else if (zbounds.length > 0) {
      try { map.fitBounds(zbounds, { padding: [30, 30], maxZoom: 13 }); } catch(e){}
    }
  }

  if (MODE === 'picker' && EMIT) {
    // Surish boshlandi — RN tomonda pin ko'tariladi, narx pufakchasi yuklanish holatiga o'tadi
    map.on('movestart', function(){ post({ type: 'movestart' }); });
    var lastLat = null, lastLng = null, emitTimer = null;
    // Barmoq ekranda turganda markaz yuborilmaydi — aks holda qizil zonaga tushgan pin
    // foydalanuvchi hali surayotganda qaytarib yuborilardi. Barmoq uzilgach yuboriladi.
    var touching = 0, pendingEmit = false;
    var emit = function(){
      if (touching > 0) { pendingEmit = true; return; }
      pendingEmit = false;
      var ctr = map.getCenter();
      if (lastLat !== null) {
        var dLat = Math.abs(ctr.lat - lastLat);
        var dLng = Math.abs(ctr.lng - lastLng);
        if (dLat < 0.00005 && dLng < 0.00005) return;
      }
      lastLat = ctr.lat; lastLng = ctr.lng;
      post({ type: 'center', lat: ctr.lat, lng: ctr.lng });
    };
    var debouncedEmit = function(){
      if (emitTimer) clearTimeout(emitTimer);
      emitTimer = setTimeout(emit, 250);
    };
    map.on('moveend', debouncedEmit);
    var mapEl = map.getContainer();
    var onTouch = function(e){ touching = e.touches ? e.touches.length : 0; };
    var onRelease = function(e){
      touching = e.touches ? e.touches.length : 0;
      if (touching === 0 && pendingEmit) debouncedEmit();
    };
    mapEl.addEventListener('touchstart', onTouch, { passive: true, capture: true });
    mapEl.addEventListener('touchend', onRelease, { passive: true, capture: true });
    mapEl.addEventListener('touchcancel', onRelease, { passive: true, capture: true });
    setTimeout(emit, 300);
  }

  window.recenter = function(lat, lng, z){ map.setView([lat, lng], z || map.getZoom()); };
  post({ type: 'ready' });
</script>
</body>
</html>`;
}

export const MapWebView = forwardRef<MapWebViewHandle, Props>(function MapWebView(props, ref) {
  const webRef = useRef<WebView>(null);

  const html = useMemo(
    () => buildHtml(props),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      props.mode,
      props.isDark,
      JSON.stringify(props.markers),
      JSON.stringify(props.routes),
      JSON.stringify(props.zones),
      JSON.stringify(props.restricted),
      JSON.stringify(props.userLoc),
      !!props.hideCenterPin,
      !!props.onEditPoint,
    ]
  );

  useImperativeHandle(ref, () => ({
    recenter: (lat, lng, zoom) => {
      webRef.current?.injectJavaScript(
        `window.recenter && window.recenter(${lat}, ${lng}, ${zoom ?? "undefined"}); true;`
      );
    },
    setPreviewRoute: (coords) => {
      webRef.current?.injectJavaScript(
        `window.setPreview && window.setPreview(${JSON.stringify(coords)}); true;`
      );
    },
  }));

  return (
    <WebView
      ref={webRef}
      originWhitelist={["*"]}
      source={{ html }}
      style={props.style}
      javaScriptEnabled
      domStorageEnabled
      nestedScrollEnabled
      androidLayerType="hardware"
      onMessage={(e) => {
        try {
          const msg = JSON.parse(e.nativeEvent.data);
          if (msg.type === "center" && props.onCenterChange) {
            props.onCenterChange(msg.lat, msg.lng);
          } else if (msg.type === "route" && props.onRoutePress) {
            props.onRoutePress(msg.id);
          } else if (msg.type === "zone" && props.onZonePress) {
            props.onZonePress(msg.id);
          } else if (msg.type === "movestart" && props.onMoveStart) {
            props.onMoveStart();
          } else if (msg.type === "editPoint" && props.onEditPoint) {
            if (msg.target === "start") props.onEditPoint("start");
            else if (typeof msg.target === "number" && msg.target >= 0) props.onEditPoint(msg.target);
          }
        } catch {
          /* ignore */
        }
      }}
    />
  );
});
