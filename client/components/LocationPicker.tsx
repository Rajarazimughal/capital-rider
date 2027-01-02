
import { useEffect, useMemo, useState } from "react";
import { MapPin, Search, Crosshair, Loader2 } from "lucide-react";
import { Label } from "./Label";
import { MapFrame } from "./MapFrame";

type PickedLocation = { id: string; name: string; area: string; lat: number; lng: number };
type SearchHit = { place_id: number; display_name: string; lat: string; lon: string };
type Props = { label: string; value: PickedLocation | null; onChange: (value: PickedLocation | null) => void };

function mapDocument(lat: number, lng: number) {
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>@import url("https://unpkg.com/leaflet@1.9.4/dist/leaflet.css");html,body,#map{height:100%;width:100%;margin:0} .leaflet-control-attribution{font-size:9px}</style></head><body><div id="map"></div><script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script><script>const map=L.map('map').setView([${lat},${lng}],15);L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'© OpenStreetMap'}).addTo(map);let pin=L.marker([${lat},${lng}],{draggable:true}).addTo(map);function send(p){parent.postMessage({type:'capitalride-pin',lat:p.lat,lng:p.lng},'*')}map.on('click',e=>{pin.setLatLng(e.latlng);send(e.latlng)});pin.on('dragend',()=>send(pin.getLatLng()));</script></body></html>`;
}

export function LocationPicker({ label, value, onChange }: Props) {
  const [query, setQuery] = useState(value?.name ?? "");
  const [note, setNote] = useState(value?.area ?? "");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [saving, setSaving] = useState(false);
  const [pin, setPin] = useState<{lat:number;lng:number} | null>(value ? {lat:value.lat,lng:value.lng} : null);
  const [error, setError] = useState("");
  const center = pin ?? {lat:33.6844,lng:73.0479};
  const mapSrc = useMemo(() => mapDocument(center.lat,center.lng), [center.lat,center.lng]);

  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.data?.type === "capitalride-pin" && Number.isFinite(Number(event.data.lat)) && Number.isFinite(Number(event.data.lng))) setPin({lat:Number(event.data.lat),lng:Number(event.data.lng)});
    };
    window.addEventListener("message",handler);
    return () => window.removeEventListener("message",handler);
  }, []);

  useEffect(() => {
    const text = query.trim();
    if (text.length < 3) { setHits([]); return; }
    let active = true;
    const timer = window.setTimeout(async () => {
      setSearching(true); setError("");
      try {
        const url = "https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=6&countrycodes=pk&q=" + encodeURIComponent(text);
        const response = await fetch(url,{headers:{Accept:"application/json"}});
        if (!response.ok) throw new Error("Search service unavailable");
        const rows = await response.json();
        if (active) setHits(Array.isArray(rows) ? rows : []);
      } catch { if (active) setError("Could not find this place. Please try again."); }
      finally { if (active) setSearching(false); }
    },650);
    return () => { active = false; window.clearTimeout(timer); };
  },[query]);

  async function saveLocation(name: string, lat: number, lng: number, area: string) {
    setSaving(true); setError("");
    try {
      const response = await fetch("/app-api/locations",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name,area,lat,lng})});
      if (!response.ok) throw new Error("Save failed");
      const row = await response.json();
      onChange({id:String(row.id),name:row.name,area:row.area??"",lat:Number(row.lat),lng:Number(row.lng)});
      setQuery(name); setNote(area); setPin({lat:Number(row.lat),lng:Number(row.lng)}); setHits([]);
    } catch { setError("Could not save this place. Please try again."); }
    finally { setSaving(false); }
  }

  return <div className="space-y-2">
    <Label>{label}</Label>
    <div className="relative">
      <div className="flex items-center gap-2 rounded-md border bg-background px-3">
        <Search className="size-4 shrink-0 text-secondary"/>
        <input className="w-full bg-transparent py-3 outline-none" value={query} onChange={e=>{setQuery(e.target.value);onChange(null);}} placeholder="Street, sector, building ya jagah ka naam"/>
        {searching && <Loader2 className="size-4 animate-spin text-secondary"/>}
      </div>
      {hits.length>0 && <div className="max-h-52 overflow-auto rounded-md border bg-background shadow-lg">{hits.map(hit=><button type="button" key={hit.place_id} className="block w-full border-b px-3 py-3 text-left text-sm last:border-0 hover:bg-inset" onClick={()=>{const lat=Number(hit.lat),lng=Number(hit.lon);setPin({lat,lng});setQuery(hit.display_name);setHits([]);void saveLocation(hit.display_name,lat,lng,note);}}><span className="flex gap-2"><MapPin className="mt-0.5 size-4 shrink-0"/><span>{hit.display_name}</span></span></button>)}</div>}
    </div>
    <input className="w-full rounded-md border bg-background p-2 text-sm" value={note} onChange={e=>setNote(e.target.value)} placeholder="Gali, ghar number ya qareebi nishani (optional)"/>
    <div className="overflow-hidden rounded-lg border">
      <MapFrame key={mapSrc} title={label + " map pin"} srcDoc={mapSrc} sandbox="allow-scripts allow-same-origin" className="h-64 w-full"/>
      <div className="flex items-center justify-between gap-2 bg-inset px-3 py-2 text-xs text-secondary"><span>Tap your exact location on the map or drag the pin.</span><Crosshair className="size-4 shrink-0"/></div>
    </div>
    <button type="button" disabled={!pin||saving||!query.trim()} onClick={()=>void saveLocation(query.trim(),pin!.lat,pin!.lng,note.trim())} className="w-full rounded-md bg-btn px-3 py-2 text-sm font-medium text-btn-fg disabled:opacity-50">{saving?"Saving location…":value?"Update selected location":"Use this pin / Save location"}</button>
    {value && <p className="text-xs text-success">Selected: {value.name}{value.area?" · "+value.area:""}</p>}
    {error && <p className="text-xs text-destructive">{error}</p>}
    <p className="text-xs text-secondary">Map/search data: OpenStreetMap. Apni gali ya landmark upar likh sakte hain.</p>
  </div>;
}
