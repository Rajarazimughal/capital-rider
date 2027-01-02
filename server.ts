
import { Hono } from "hono";
import { neon, types } from "@neondatabase/serverless";
import { auth } from "./auth";
import { createRemoteJWKSet, jwtVerify } from "jose";

types.setTypeParser(types.builtins.NUMERIC, (v) => Number(v));
types.setTypeParser(types.builtins.INT8, (v) => Number(v));
types.setTypeParser(types.builtins.DATE, (v) => v);

type Env = { DATABASE_URL: string; ABLY_API_KEY?: string; NEON_AUTH_JWKS_URL?: string; NEON_AUTH_BASE_URL?: string };
type AuthUser = { id: string; email?: string; emailVerified?: boolean; name?: string; image?: string };
const app = new Hono<{ Bindings: Env; Variables: { user: AuthUser } }>();
const DEV_AUTH_BASE_URL = "https://ep-curly-voice-br4gvwxp.neonauth.c-6.ap-southeast-1.aws.neon.tech/neondb/auth";
let remoteJwks: ReturnType<typeof createRemoteJWKSet> | null = null;
let remoteJwksUrl = "";
app.use("/app-api/*", async (c, next) => {
  const header = c.req.header("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (token) {
    try {
      const baseUrl = c.env.NEON_AUTH_BASE_URL || DEV_AUTH_BASE_URL;
      const jwksUrl = c.env.NEON_AUTH_JWKS_URL || baseUrl.replace(/\/$/, "") + "/.well-known/jwks.json";
      if (!remoteJwks || remoteJwksUrl !== jwksUrl) {
        remoteJwks = createRemoteJWKSet(new URL(jwksUrl));
        remoteJwksUrl = jwksUrl;
      }
      const verified = await jwtVerify(token, remoteJwks, { issuer: new URL(baseUrl).origin });
      const claims = verified.payload;
      if (typeof claims.sub === "string") c.set("user", {
        id: claims.sub,
        email: typeof claims.email === "string" ? claims.email : undefined,
        emailVerified: claims.emailVerified === true || claims.email_verified === true,
        name: typeof claims.name === "string" ? claims.name : undefined,
        image: typeof claims.picture === "string" ? claims.picture : undefined,
      });
    } catch (error) {
      const failure = error as { name?: unknown; code?: unknown; claim?: unknown };
      const diagnosticName = typeof failure?.name === "string" ? failure.name : "UnknownError";
      const diagnosticCode = typeof failure?.code === "string" ? failure.code : "unknown";
      const diagnosticClaim = typeof failure?.claim === "string" ? failure.claim : "unknown";
      let tokenIssuer = "unavailable";
      try {
        const payloadPart = token.split(".")[1];
        if (payloadPart) {
          const normalized = payloadPart.replace(/-/g, "+").replace(/_/g, "/");
          const payload = JSON.parse(atob(normalized + "=".repeat((4 - normalized.length % 4) % 4))) as { iss?: unknown };
          if (typeof payload.iss === "string") tokenIssuer = payload.iss;
        }
      } catch { /* keep diagnostic issuer unavailable */ }
      // Development-only diagnostic; never expose or log bearer tokens or user details.
      if ((c.env as Env & { ENVIRONMENT?: string }).ENVIRONMENT === "development-preview") {
        c.header("X-Auth-Debug", diagnosticName + ":" + diagnosticCode + ":" + diagnosticClaim + ":token_iss=" + encodeURIComponent(tokenIssuer));
      }
      console.warn("[auth] JWT verification failed", { name: diagnosticName, code: diagnosticCode, claim: diagnosticClaim, tokenIssuer });
    }
  }
  await next();
});

// Development-only Admin allowlist. Keep Production/main unchanged.
async function isAdminUser(c: any): Promise<boolean> {
  const user = auth(c).user();
  return !!user && user.emailVerified === true && String(user.email || "").trim().toLowerCase() === "rizwankhan.rk.rk35@gmail.com";
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hashAdminPin(pin: string, salt: string): Promise<string> {
  const input = new TextEncoder().encode(salt + ":" + pin);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return hex(new Uint8Array(digest));
}

async function isAdminConsole(c: any, suppliedPin?: string): Promise<boolean> {
  if (!(await isAdminUser(c))) return false;
  const user = auth(c).user();
  const sql = neon(c.env.DATABASE_URL);
  const [profile] = await sql`SELECT mobile FROM passenger_profiles WHERE user_id=${user.id} LIMIT 1`;
  const [credential] = await sql`SELECT mobile, pin_salt, pin_hash FROM admin_console_credentials WHERE id=1`;
  if (!profile || !credential) return false;
  if (String(profile.mobile ?? "").replace(/[^0-9]/g, "") !== String(credential.mobile ?? "").replace(/[^0-9]/g, "")) return false;
  const pin = suppliedPin ?? c.req.header("X-Admin-Pin");
  if (typeof pin !== "string" || !/^\d{6}$/.test(pin)) return false;
  const candidate = await hashAdminPin(pin, String(credential.pin_salt));
  return candidate === String(credential.pin_hash);
}

// Ably Web Push: the API key stays server-side. Browser tokens are limited to one account channel.
app.get("/app-api/ably/config", (c) => {
  const user = auth(c).user();
  if (!user) return c.json({ error: "Sign in required" }, 401);
  return c.json({ channel: "capital-rider:user:" + user.id });
});

app.get("/app-api/ably/token", async (c) => {
  const user = auth(c).user();
  if (!user) return c.json({ error: "Sign in required" }, 401);
  const key = c.env.ABLY_API_KEY;
  if (!key || !key.includes(":")) return c.json({ error: "Ably server key is not configured." }, 503);
  const channel = "capital-rider:user:" + user.id;
  const keyName = key.slice(0, key.indexOf(":"));
  const response = await fetch("https://main.realtime.ably.net/keys/" + encodeURIComponent(keyName) + "/requestToken", {
    method: "POST",
    headers: { "Authorization": "Basic " + btoa(key), "Content-Type": "application/json" },
    body: JSON.stringify({ keyName, timestamp: Date.now(), nonce: crypto.randomUUID(), clientId: String(user.id), capability: JSON.stringify({ [channel]: ["subscribe", "push-subscribe"] }), ttl: 3600000 })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) return c.json({ error: "Ably token could not be issued." }, 502);
  return c.json(data, 200, { "Cache-Control": "no-store" });
});

async function publishRidePush(env: Env, userId: string | number | null | undefined, title: string, body: string, url: string, tag: string) {
  const key = env.ABLY_API_KEY;
  if (!key || !userId) return false;
  const channel = "capital-rider:user:" + userId;
  try {
    const response = await fetch("https://main.realtime.ably.net/channels/" + encodeURIComponent(channel) + "/messages", {
      method: "POST",
      headers: { "Authorization": "Basic " + btoa(key), "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "capital-rider-notification",
        data: { title, body, url, tag },
        extras: { push: { notification: { title, body }, data: { url, tag } } }
      })
    });
    return response.ok;
  } catch { return false; }
}

let rideLocationNameSchemaReady=false;
async function ensureRideLocationNameSchema(sql:any){if(rideLocationNameSchemaReady)return;await sql`ALTER TABLE rides ADD COLUMN IF NOT EXISTS pickup_location_name text`;await sql`ALTER TABLE rides ADD COLUMN IF NOT EXISTS dropoff_location_name text`;rideLocationNameSchemaReady=true;}
function dispatchClass(type:string,model:string){const t=(type??"").toLowerCase().trim(),m=(model??"").toLowerCase();const classes:Record<string,string>={bike:"Bike",rickshaw:"Rickshaw",mini:"Mini",ac:"AC",premium:"Premium"};if(classes[t])return classes[t];if(m.includes("alto")||m.includes("cultus")||m.includes("wagon r")||m.includes("mehran"))return "Mini";if(m.includes("corolla")||m.includes("honda city")||m.includes("yaris")||m.includes("prius")||m.includes("civic"))return "AC";return type;}
function geoDistanceKm(aLat:number,aLng:number,bLat:number,bLng:number){const rad=(v:number)=>v*Math.PI/180,dl=rad(bLat-aLat),dg=rad(bLng-aLng),h=Math.sin(dl/2)**2+Math.cos(rad(aLat))*Math.cos(rad(bLat))*Math.sin(dg/2)**2;return 6371*2*Math.asin(Math.sqrt(h));}
function dispatchRadius(drivers:any[],lat:number,lng:number,carType:string){const compatible=drivers.filter(d=>{const cls=dispatchClass(d.carType,d.carModel);return (cls==="AC"?["AC","Mini"]:[cls]).includes(carType)&&d.lat!=null&&d.lng!=null;});const nearest=compatible.reduce((min,d)=>Math.min(min,geoDistanceKm(lat,lng,Number(d.lat),Number(d.lng))),Infinity);return nearest<=3?3:nearest<=5?5:nearest<=7?7:0;}


// Personal emergency contacts and in-ride safety alerts.
app.get("/app-api/safety/contacts",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL);return c.json(await sql`SELECT id::text AS id,name,phone,relationship FROM emergency_contacts WHERE user_id=${user.id} ORDER BY created_at DESC LIMIT 5`);});
app.post("/app-api/safety/contacts",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json(),name=String(b.name??"").trim(),phone=String(b.phone??"").trim(),relationship=String(b.relationship??"").trim().slice(0,60);if(name.length<1||name.length>100||phone.length<7||phone.length>30||!/^[+0-9()\-\\s]+$/.test(phone))return c.json({error:"Enter a valid contact name and phone number."},400);const sql=neon(c.env.DATABASE_URL);const [count]=await sql`SELECT count(*)::int AS n FROM emergency_contacts WHERE user_id=${user.id}`;if(Number(count.n)>=5)return c.json({error:"You can save up to five emergency contacts."},400);const [row]=await sql`INSERT INTO emergency_contacts(user_id,name,phone,relationship) VALUES(${user.id},${name},${phone},${relationship}) RETURNING id::text AS id,name,phone,relationship`;return c.json(row,201);});
app.delete("/app-api/safety/contacts/:id",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL);await sql`DELETE FROM emergency_contacts WHERE id=${c.req.param("id")}::bigint AND user_id=${user.id}`;return c.body(null,204);});
app.post("/app-api/rides/:id/safety/sos",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json().catch(()=>({})),lat=b.lat==null?null:Number(b.lat),lng=b.lng==null?null:Number(b.lng),note=String(b.note??"").trim().slice(0,500);if((lat!==null&&(!Number.isFinite(lat)||Math.abs(lat)>90))||(lng!==null&&(!Number.isFinite(lng)||Math.abs(lng)>180)))return c.json({error:"Invalid location."},400);const sql=neon(c.env.DATABASE_URL);const [ride]=await sql`SELECT r.id,r.status,pp.user_id AS passenger_user_id,da.applicant_user_id AS driver_user_id FROM rides r LEFT JOIN passenger_profiles pp ON pp.id=r.passenger_id LEFT JOIN drivers d ON d.id=r.driver_id LEFT JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') AND da.status='approved' WHERE r.id=${c.req.param("id")}::bigint LIMIT 1`;if(!ride||!["driver assigned","on trip"].includes(ride.status))return c.json({error:"Safety alert is available only during an active assigned ride."},404);const role=ride.passenger_user_id===user.id?"passenger":ride.driver_user_id===user.id?"driver":null;if(!role)return c.json({error:"This ride does not belong to your account."},403);const [event]=await sql`INSERT INTO ride_safety_events(ride_id,user_id,actor_role,event_type,note,lat,lng) VALUES(${ride.id},${user.id},${role},'sos',${note},${lat},${lng}) RETURNING id::text AS id,created_at AS "createdAt",status`;return c.json({ok:true,event,emergencyNumbers:{rescue:"1122",police:"15"},message:"Safety alert saved for Capital Rider Admin. Please call emergency services now if you are in immediate danger."},201);});
app.get("/app-api/admin/safety/events",async(c)=>{if(!(await isAdminConsole(c)))return c.json({error:"Admin access only. Enter your Admin PIN."},403);const sql=neon(c.env.DATABASE_URL);const rows=await sql`SELECT e.id::text AS id,e.ride_id::text AS "rideId",e.actor_role AS "actorRole",e.event_type AS "eventType",e.note,e.lat,e.lng,e.status,e.created_at AS "createdAt",e.user_id AS "userId",CASE WHEN e.actor_role='driver' THEN COALESCE(d.name,da.name) ELSE pp.name END AS "personName",CASE WHEN e.actor_role='driver' THEN COALESCE(d.phone,da.phone) ELSE pp.mobile END AS phone FROM ride_safety_events e LEFT JOIN rides r ON r.id=e.ride_id LEFT JOIN passenger_profiles pp ON pp.id=r.passenger_id LEFT JOIN drivers d ON d.id=r.driver_id LEFT JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') AND da.status='approved' ORDER BY e.created_at DESC LIMIT 100`;return c.json(rows);});
app.patch("/app-api/admin/safety/events/:id",async(c)=>{const admin=auth(c).user();if(!(await isAdminConsole(c)))return c.json({error:"Admin access only. Enter your Admin PIN."},403);const b=await c.req.json(),status=String(b.status??"");if(!["reviewing","resolved","false_alarm"].includes(status))return c.json({error:"Invalid safety event status."},400);const sql=neon(c.env.DATABASE_URL);const [row]=await sql`UPDATE ride_safety_events SET status=${status},reviewed_at=NOW(),reviewed_by=${admin?.id??null} WHERE id=${c.req.param("id")}::bigint RETURNING id::text AS id,status`;return row?c.json(row):c.json({error:"Safety event not found."},404);});

app.get("/app-api/locations", async (c) => {
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const sql = neon(c.env.DATABASE_URL);
 const isAdmin=await isAdminUser(c);
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 const visible=await sql`SELECT DISTINCT l.id::text AS id,l.name,l.area,l.lat,l.lng FROM locations l WHERE (${isAdmin} OR l.owner_user_id IS NULL OR l.owner_user_id=${user.id} OR EXISTS(SELECT 1 FROM rides r WHERE ((r.passenger_id=(SELECT id FROM passenger_profiles WHERE user_id=${user.id})) OR (r.driver_id=${driver?.id??null}) OR (r.status='open' AND ${driver?.id!=null})) AND (r.pickup_location_id=l.id::text OR r.dropoff_location_id=l.id::text OR r.pending_dropoff_location_id=l.id))) ORDER BY id DESC`;
 if(c.req.query("limit")===undefined&&c.req.query("offset")===undefined&&c.req.query("q")===undefined)return c.json(visible);
	const { limit, offset, q } = c.req.query();
	if (limit === undefined && offset === undefined && q === undefined) return c.json(await sql`SELECT "id"::text AS "id", "name", "area", "lat", "lng" FROM "locations" ORDER BY "id" DESC`);
	const take = Math.min(Math.max(Math.floor(Number(limit)) || 50, 1), 500);
	const skip = Math.max(Math.floor(Number(offset)) || 0, 0);
	const find = (q ?? "").trim().toLowerCase();
	const [rows, counted] = await Promise.all([
		sql`SELECT "id"::text AS "id", "name", "area", "lat", "lng" FROM "locations" WHERE (${isAdmin} OR owner_user_id IS NULL OR owner_user_id=${user.id} OR EXISTS(SELECT 1 FROM rides r WHERE ((r.passenger_id=(SELECT id FROM passenger_profiles WHERE user_id=${user.id})) OR (r.driver_id=${driver?.id??null}) OR (r.status='open' AND ${driver?.id!=null})) AND (r.pickup_location_id=locations.id::text OR r.dropoff_location_id=locations.id::text OR r.pending_dropoff_location_id=locations.id))) AND (${find} = '' OR strpos(lower(concat_ws(' ', "name", "area")), ${find}) > 0) ORDER BY "locations"."id" DESC LIMIT ${take} OFFSET ${skip}`,
		sql`SELECT count(*) AS total FROM "locations" WHERE (${isAdmin} OR owner_user_id IS NULL OR owner_user_id=${user.id} OR EXISTS(SELECT 1 FROM rides r WHERE ((r.passenger_id=(SELECT id FROM passenger_profiles WHERE user_id=${user.id})) OR (r.driver_id=${driver?.id??null}) OR (r.status='open' AND ${driver?.id!=null})) AND (r.pickup_location_id=locations.id::text OR r.dropoff_location_id=locations.id::text OR r.pending_dropoff_location_id=locations.id))) AND (${find} = '' OR strpos(lower(concat_ws(' ', "name", "area")), ${find}) > 0)`,
	]);
	return c.json({ rows, total: Number(counted[0]?.total ?? 0) });
});
app.post("/app-api/locations", async (c) => {
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const b=await c.req.json(),name=String(b.name??"").trim(),lat=Number(b.lat),lng=Number(b.lng);
 if(!name||name.length>300||!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)return c.json({error:"Enter a valid place and map location."},400);
 const sql=neon(c.env.DATABASE_URL),area=String(b.area??"").slice(0,300);
 const [existing]=await sql`SELECT id::text AS id,name,area,lat,lng FROM locations WHERE owner_user_id=${user.id} AND abs(lat-${lat})<0.00008 AND abs(lng-${lng})<0.00008 ORDER BY id DESC LIMIT 1`;
 if(existing)return c.json(existing);
 const [row]=await sql`INSERT INTO locations(name,area,lat,lng,owner_user_id) VALUES(${name},${area},${lat},${lng},${user.id}) RETURNING id::text AS id,name,area,lat,lng`;
 return c.json(row,201);
});
app.patch("/app-api/locations/:id", async (c) => {
 const user=auth(c).user();if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);

	const b = await c.req.json();
	const sql = neon(c.env.DATABASE_URL);
	const [row] = await sql`UPDATE "locations" SET "name" = CASE WHEN ${"name" in b} THEN ${b.name ?? null} ELSE "name" END, "area" = CASE WHEN ${"area" in b} THEN ${b.area ?? null} ELSE "area" END, "lat" = CASE WHEN ${"lat" in b} THEN ${b.lat === "" ? null : b.lat ?? null} ELSE "lat" END, "lng" = CASE WHEN ${"lng" in b} THEN ${b.lng === "" ? null : b.lng ?? null} ELSE "lng" END WHERE "id" = ${c.req.param("id")}::bigint RETURNING "id"::text AS "id", "name", "area", "lat", "lng"`;
	return row ? c.json(row) : c.json({ error: "not found" }, 404);
});
app.delete("/app-api/locations/:id", async (c) => {
 const user=auth(c).user();if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);
	const sql = neon(c.env.DATABASE_URL);
	await sql`DELETE FROM "locations" WHERE "id" = ${c.req.param("id")}::bigint`;
	return c.body(null, 204);
});

app.get("/app-api/drivers", async (c) => {
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const sql = neon(c.env.DATABASE_URL);
 const isAdmin=await isAdminUser(c);
 if(!isAdmin){const [own]=await sql`SELECT id::text AS id,name,car_type AS "carType",vehicle_brand AS "vehicleBrand",car_model AS "carModel",model_year AS "modelYear",vehicle_color AS "vehicleColor",car_number AS "carNumber",rating,availability,lat,lng,photo,accepts_rides AS "acceptsRides",accepts_courier AS "acceptsCourier" FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;return c.json(own?[own]:[]);}
 const { limit, offset, q } = c.req.query();
	if (limit === undefined && offset === undefined && q === undefined) return c.json(await sql`SELECT "id"::text AS "id", "name", "occupation", "car_type" AS "carType", "vehicle_brand" AS "vehicleBrand", "model_year" AS "modelYear", "vehicle_color" AS "vehicleColor", "car_model" AS "carModel", "car_number" AS "carNumber", "phone", "jazzcash_number" AS "jazzCashNumber", "easypaisa_number" AS "easypaisaNumber", "rating", "availability", "lat", "lng", "photo", "accepts_rides" AS "acceptsRides", "accepts_courier" AS "acceptsCourier" FROM "drivers" ORDER BY "id" DESC`);
	const take = Math.min(Math.max(Math.floor(Number(limit)) || 50, 1), 500);
	const skip = Math.max(Math.floor(Number(offset)) || 0, 0);
	const find = (q ?? "").trim().toLowerCase();
	const [rows, counted] = await Promise.all([
		sql`SELECT "id"::text AS "id", "name", "car_type" AS "carType", "car_model" AS "carModel", "car_number" AS "carNumber", "phone", "jazzcash_number" AS "jazzCashNumber", "easypaisa_number" AS "easypaisaNumber", "rating", "availability", "lat", "lng", "photo", "accepts_rides" AS "acceptsRides", "accepts_courier" AS "acceptsCourier" FROM "drivers" WHERE (${find} = '' OR strpos(lower(concat_ws(' ', "name", "car_type", "car_model", "car_number", "availability", "photo")), ${find}) > 0) ORDER BY "drivers"."id" DESC LIMIT ${take} OFFSET ${skip}`,
		sql`SELECT count(*) AS total FROM "drivers" WHERE (${find} = '' OR strpos(lower(concat_ws(' ', "name", "car_type", "car_model", "car_number", "availability", "photo")), ${find}) > 0)`,
	]);
	return c.json({ rows, total: Number(counted[0]?.total ?? 0) });
});
app.post("/app-api/drivers/me/location",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const b=await c.req.json(),lat=Number(b.lat),lng=Number(b.lng),accuracy=Number(b.accuracy??9999);
 if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180)return c.json({error:"Invalid location."},400);
 const sql=neon(c.env.DATABASE_URL);
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!driver)return c.json({error:"Approved driver profile not found."},403);
 const [row]=await sql`UPDATE drivers SET lat=${lat},lng=${lng} WHERE id=${String(driver.id)}::bigint RETURNING id::text AS id,lat,lng`;
 const [active]=await sql`SELECT r.id::text AS id,r.status,r.driver_arrived_at AS "driverArrivedAt",r.passenger_coming_at AS "passengerComingAt",r.estimated_distance_km AS "estimatedDistanceKm",6371*2*ASIN(SQRT(POWER(SIN(RADIANS((p.lat-${lat})/2)),2)+COS(RADIANS(${lat}))*COS(RADIANS(p.lat))*POWER(SIN(RADIANS((p.lng-${lng})/2)),2))) AS pickup_km,6371*2*ASIN(SQRT(POWER(SIN(RADIANS((d.lat-${lat})/2)),2)+COS(RADIANS(${lat}))*COS(RADIANS(d.lat))*POWER(SIN(RADIANS((d.lng-${lng})/2)),2))) AS dropoff_km FROM rides r JOIN locations p ON p.id::text=r.pickup_location_id::text JOIN locations d ON d.id::text=r.dropoff_location_id::text WHERE r.driver_id=${String(driver.id)}::bigint AND r.status IN ('driver assigned','on trip') LIMIT 1`;
 if(active&&accuracy<=50&&active.status==='driver assigned'){
  if(!active.driverArrivedAt&&Number(active.pickup_km)<=0.15){const [arrived]=await sql`UPDATE rides SET driver_arrived_at=NOW() WHERE id=${active.id}::bigint AND status='driver assigned' AND driver_arrived_at IS NULL RETURNING passenger_id AS "passengerId"`;if(arrived){const [target]=await sql`SELECT user_id AS "userId" FROM passenger_profiles WHERE id=${String(arrived.passengerId)}::bigint`;await publishRidePush(c.env,target?.userId,"Driver arrived","Your driver has reached the pickup point.","/","driver-arrived-"+active.id);}}
  if(active.driverArrivedAt&&active.passengerComingAt&&Number(active.pickup_km)>=0.08){const [count]=await sql`UPDATE rides SET gps_pickup_departure_count=gps_pickup_departure_count+1 WHERE id=${active.id}::bigint AND status='driver assigned' RETURNING gps_pickup_departure_count AS n`;if(Number(count?.n)>=2)await sql`UPDATE rides SET status='on trip',actual_distance_km=NULL,distance_source=NULL,gps_pickup_departure_count=0 WHERE id=${active.id}::bigint AND status='driver assigned' AND passenger_coming_at IS NOT NULL`;}else if(Number(active.pickup_km)<0.08)await sql`UPDATE rides SET gps_pickup_departure_count=0 WHERE id=${active.id}::bigint AND status='driver assigned'`;
 }else if(active&&accuracy<=50&&active.status==='on trip'){
  if(Number(active.dropoff_km)<=0.08){const [count]=await sql`UPDATE rides SET gps_destination_near_count=gps_destination_near_count+1 WHERE id=${active.id}::bigint AND status='on trip' RETURNING gps_destination_near_count AS n`;if(Number(count?.n)>=2){const distance=Number(active.estimatedDistanceKm);if(distance>0)await sql`UPDATE rides SET status='completed',payment_status='pending',actual_distance_km=${distance},distance_source='booking_fixed',gps_destination_near_count=0 WHERE id=${active.id}::bigint AND status='on trip'`;}}
  else await sql`UPDATE rides SET gps_destination_near_count=0 WHERE id=${active.id}::bigint AND status='on trip'`;
 }
 return c.json(row);
});
app.post("/app-api/rides/:id/arrived",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const sql=neon(c.env.DATABASE_URL),id=c.req.param("id");
 const [driver]=await sql`SELECT d.id,d.lat,d.lng FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!driver||driver.lat==null||driver.lng==null)return c.json({error:"Turn on GPS and update your location before marking arrival."},403);
 const [ride]=await sql`SELECT r.id,r.status,r.driver_arrived_at AS "driverArrivedAt",p.lat AS "pickupLat",p.lng AS "pickupLng" FROM rides r JOIN locations p ON p.id::text=r.pickup_location_id::text WHERE r.id=${id}::bigint AND r.driver_id=${String(driver.id)}::bigint`;
 if(!ride||ride.status!=="driver assigned")return c.json({error:"This is not your active pickup."},409);
 const km=6371*2*ASIN(SQRT(POWER(SIN(RADIANS((Number(ride.pickupLat)-Number(driver.lat))/2)),2)+COS(RADIANS(Number(driver.lat)))*COS(RADIANS(Number(ride.pickupLat)))*POWER(SIN(RADIANS((Number(ride.pickupLng)-Number(driver.lng))/2)),2)));
 if(km>0.15)return c.json({error:"You must be within 150 metres of the pickup point to mark arrival."},403);
 const [row]=await sql`UPDATE rides SET driver_arrived_at=COALESCE(driver_arrived_at,NOW()) WHERE id=${id}::bigint AND driver_id=${String(driver.id)}::bigint AND status='driver assigned' RETURNING id::text AS id,driver_arrived_at AS "driverArrivedAt"`;
 return row?c.json(row):c.json({error:"Could not mark arrival."},409);
});
app.post("/app-api/rides/:id/start",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const b=await c.req.json().catch(()=>({})),sql=neon(c.env.DATABASE_URL),id=c.req.param("id");
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!driver)return c.json({error:"Approved driver profile required."},403);
 const [ride]=await sql`SELECT status,driver_id AS "driverId",driver_arrived_at AS "driverArrivedAt",ride_pin AS "ridePin" FROM rides WHERE id=${id}::bigint`;
 if(!ride||String(ride.driverId)!==String(driver.id)||ride.status!=="driver assigned")return c.json({error:"This is not your assigned ride."},409);
 if(!ride.driverArrivedAt)return c.json({error:"Mark your arrival at the pickup point before starting the ride."},409);
 if(ride.ridePin&&String(b.ridePin??"")!==String(ride.ridePin))return c.json({error:"The Ride PIN is incorrect."},403);
 const [row]=await sql`UPDATE rides SET status='on trip' WHERE id=${id}::bigint AND driver_id=${String(driver.id)}::bigint AND status='driver assigned' AND driver_arrived_at IS NOT NULL RETURNING id::text AS id,status`;
 return row?c.json(row):c.json({error:"Ride could not be started."},409);
});
app.get("/app-api/drivers/by/car_number/:value", async (c) => {
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
	const v = c.req.param("value");
	const sql = neon(c.env.DATABASE_URL);
	return c.json(await sql`SELECT "id"::text AS "id", "name", "car_type" AS "carType", "car_model" AS "carModel", "car_number" AS "carNumber", "rating", "availability", "photo" FROM "drivers" WHERE "car_number" = ${v} ORDER BY "drivers"."id" DESC`);
});
app.post("/app-api/drivers", async (c) => {
 const user=auth(c).user();if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);
	const b = await c.req.json();
	const sql = neon(c.env.DATABASE_URL);
	const [row] = await sql`INSERT INTO "drivers" ("name", "car_type", "car_model", "car_number", "rating", "availability", "photo") VALUES (${b.name ?? null}, ${b.carType === "" ? null : b.carType ?? null}, ${b.carModel ?? null}, ${b.carNumber ?? null}, ${b.rating === "" ? null : b.rating ?? null}, ${b.availability === "" ? null : b.availability ?? null}, ${b.photo ?? null}) RETURNING "id"::text AS "id", "name", "car_type" AS "carType", "car_model" AS "carModel", "car_number" AS "carNumber", "phone", "rating", "availability", "lat", "lng", "photo"`;
	return c.json(row, 201);
});
app.patch("/app-api/drivers/:id", async (c) => {
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const b = await c.req.json();
 const sql = neon(c.env.DATABASE_URL);
 const isAdmin=await isAdminUser(c);
 if(!isAdmin){const [owned]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE d.id=${c.req.param("id")}::bigint AND da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved'`;if(!owned)return c.json({error:"Driver profile not found."},403);if(Object.keys(b).some(k=>!['availability','acceptsRides','acceptsCourier','occupation','carType','vehicleBrand','carModel','modelYear','vehicleColor','carNumber','easypaisaEnabled','jazzcashEnabled'].includes(k))||('availability' in b&&![ "available","offline"].includes(b.availability))||('acceptsRides' in b&&typeof b.acceptsRides!=="boolean")||('acceptsCourier' in b&&typeof b.acceptsCourier!=="boolean")||('occupation' in b&&!['City Driver','Delivery Packages','City-to-City Driver','Truck Driver'].includes(String(b.occupation)))||('carType' in b&&!['Car','Bike','Rickshaw','Truck','Mini','AC','Premium'].includes(String(b.carType)))||('carModel' in b&&String(b.carModel).trim().length>80)||('vehicleBrand' in b&&String(b.vehicleBrand).trim().length>80)||('vehicleColor' in b&&String(b.vehicleColor).trim().length>40)||('carNumber' in b&&String(b.carNumber).trim().length>30))return c.json({error:"Enter valid vehicle details or service preferences."},400);}
	const [row] = await sql`UPDATE "drivers" SET "name" = CASE WHEN ${"name" in b} THEN ${b.name ?? null} ELSE "name" END, "occupation" = CASE WHEN ${"occupation" in b} THEN ${b.occupation ?? null} ELSE "occupation" END, "car_type" = CASE WHEN ${"carType" in b} THEN ${b.carType === "" ? null : b.carType ?? null} ELSE "car_type" END, "vehicle_brand" = CASE WHEN ${"vehicleBrand" in b} THEN ${b.vehicleBrand ?? null} ELSE "vehicle_brand" END, "car_model" = CASE WHEN ${"carModel" in b} THEN ${b.carModel ?? null} ELSE "car_model" END, "model_year" = CASE WHEN ${"modelYear" in b} THEN ${b.modelYear ?? null} ELSE "model_year" END, "vehicle_color" = CASE WHEN ${"vehicleColor" in b} THEN ${b.vehicleColor ?? null} ELSE "vehicle_color" END, "lat" = CASE WHEN ${"lat" in b} THEN ${b.lat ?? null} ELSE "lat" END, "lng" = CASE WHEN ${"lng" in b} THEN ${b.lng ?? null} ELSE "lng" END, "car_number" = CASE WHEN ${"carNumber" in b} THEN ${b.carNumber ?? null} ELSE "car_number" END, "jazzcash_number" = CASE WHEN ${"jazzCashNumber" in b} THEN ${b.jazzCashNumber ?? null} ELSE "jazzcash_number" END, "easypaisa_number" = CASE WHEN ${"easypaisaNumber" in b} THEN ${b.easypaisaNumber ?? null} ELSE "easypaisa_number" END, "easypaisa_enabled" = CASE WHEN ${"easypaisaEnabled" in b} THEN ${b.easypaisaEnabled ?? false} ELSE "easypaisa_enabled" END, "jazzcash_enabled" = CASE WHEN ${"jazzcashEnabled" in b} THEN ${b.jazzcashEnabled ?? false} ELSE "jazzcash_enabled" END, "rating" = CASE WHEN ${"rating" in b} THEN ${b.rating === "" ? null : b.rating ?? null} ELSE "rating" END, "availability" = CASE WHEN ${"availability" in b} THEN ${b.availability === "" ? null : b.availability ?? null} ELSE "availability" END, "accepts_rides" = CASE WHEN ${"acceptsRides" in b} THEN ${b.acceptsRides ?? true} ELSE "accepts_rides" END, "accepts_courier" = CASE WHEN ${"acceptsCourier" in b} THEN ${b.acceptsCourier ?? false} ELSE "accepts_courier" END, "photo" = CASE WHEN ${"photo" in b} THEN ${b.photo ?? null} ELSE "photo" END WHERE "id" = ${c.req.param("id")}::bigint RETURNING "id"::text AS "id", "name", "occupation", "car_type" AS "carType", "vehicle_brand" AS "vehicleBrand", "car_model" AS "carModel", "model_year" AS "modelYear", "vehicle_color" AS "vehicleColor", "car_number" AS "carNumber", "phone", "rating", "availability", "lat", "lng", "photo", "accepts_rides" AS "acceptsRides", "accepts_courier" AS "acceptsCourier"`;
	if(row&&!isAdmin&&['occupation','carType','vehicleBrand','carModel','modelYear','vehicleColor','carNumber'].some(k=>k in b)){await sql`UPDATE driver_applications SET occupation=${b.occupation??null},car_type=${b.carType??null},vehicle_brand=${b.vehicleBrand??null},car_model=${b.carModel??null},model_year=${b.modelYear??null},vehicle_color=${b.vehicleColor??null},car_number=${b.carNumber??null},updated_at=NOW() WHERE applicant_user_id=${user.id} AND status='approved'`;}
	return row ? c.json(row) : c.json({ error: "not found" }, 404);
});
app.delete("/app-api/drivers/:id", async (c) => {
 const user=auth(c).user();if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);
	const sql = neon(c.env.DATABASE_URL);
	await sql`DELETE FROM "drivers" WHERE "id" = ${c.req.param("id")}::bigint`;
	return c.body(null, 204);
});

app.get("/app-api/open-rides", async (c) => {
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const sql = neon(c.env.DATABASE_URL);await ensureRideLocationNameSchema(sql);
 const [service]=await sql`SELECT enabled FROM service_controls WHERE service_key='local_rides'`;if(service?.enabled===false)return c.json([]);
 const [approved]=await sql`SELECT d.id,d.availability,d.lat,d.lng,d.car_type AS "carType",d.car_model AS "carModel",d.accepts_rides AS "acceptsRides" FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!approved)return c.json({error:"Approved driver profile required."},403);
 await sql`UPDATE rides SET status='cancelled' WHERE status='open' AND pickup_time < NOW() - INTERVAL '20 minutes'`;
 if(approved.availability!=='available'||approved.acceptsRides!==true||approved.lat==null||approved.lng==null)return c.json([]);
 const [busy]=await sql`SELECT id FROM rides WHERE driver_id=${String(approved.id)}::bigint AND status IN ('driver assigned','on trip') LIMIT 1`;
 const [busyCourier]=await sql`SELECT id FROM courier_orders WHERE driver_id=${String(approved.id)}::bigint AND status IN ('accepted','picked_up') LIMIT 1`;
 if(busy||busyCourier)return c.json([]);
 const onlineDrivers=await sql`SELECT d.id,d.car_type AS "carType",d.car_model AS "carModel",d.lat,d.lng FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.status='approved' AND d.approval_status='approved' AND d.availability='available' AND d.accepts_rides=TRUE AND d.lat IS NOT NULL AND d.lng IS NOT NULL`;
 // Keep the authenticated driver in the dispatch pool even if phone normalization differs across legacy rows.
 if(!onlineDrivers.some((d:any)=>String(d.id)===String(approved.id)))onlineDrivers.push({id:approved.id,carType:approved.carType,carModel:approved.carModel,lat:approved.lat,lng:approved.lng});
 const candidates=await sql`SELECT r."id"::text AS "id",r."driver_id"::text AS "driverId",r."rider_name" AS "riderName",(SELECT photo FROM passenger_profiles WHERE passenger_profiles.id=r.passenger_id) AS "passengerPhoto",(SELECT rating FROM passenger_profiles WHERE passenger_profiles.id=r.passenger_id) AS "riderAverageRating",r."pickup_location_id" AS "pickupLocationId",r."dropoff_location_id" AS "dropoffLocationId",r."pickup_location_name" AS "pickupLocationName",r."dropoff_location_name" AS "dropoffLocationName",(SELECT lat FROM locations WHERE id::text=r.pickup_location_id::text) AS "pickupLat",(SELECT lng FROM locations WHERE id::text=r.pickup_location_id::text) AS "pickupLng",(SELECT lat FROM locations WHERE id::text=r.dropoff_location_id::text) AS "dropoffLat",(SELECT lng FROM locations WHERE id::text=r.dropoff_location_id::text) AS "dropoffLng",r."pickup_time" AS "pickupTime",r."car_type" AS "carType",r."fare",r."status",r."passenger_rating" AS "passengerRating",r."driver_rating" AS "driverRating",r."payment_method" AS "paymentMethod",r."estimated_distance_km" AS "estimatedDistanceKm",r."driver_message" AS "driverMessage" FROM "rides" r WHERE r."status"='open' AND r."driver_id" IS NULL AND r.pickup_time >= NOW()-INTERVAL '20 minutes' AND NOT EXISTS(SELECT 1 FROM ride_offers ro WHERE ro.ride_id=r.id AND ro.driver_id=${String(approved.id)}::bigint AND ro.status='rejected') AND (SELECT lat FROM locations WHERE id::text=r.pickup_location_id::text) IS NOT NULL AND (SELECT lng FROM locations WHERE id::text=r.pickup_location_id::text) IS NOT NULL ORDER BY r."id" DESC`;
 const visible=[];for(const ride of candidates){const radius=dispatchRadius(onlineDrivers,Number(ride.pickupLat),Number(ride.pickupLng),ride.carType);if(radius>0&&geoDistanceKm(Number(approved.lat),Number(approved.lng),Number(ride.pickupLat),Number(ride.pickupLng))<=radius)visible.push({...ride,dispatchRadiusKm:radius});}return c.json(visible);
});
app.get("/app-api/rides", async (c) => {
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const sql = neon(c.env.DATABASE_URL);await ensureRideLocationNameSchema(sql);
 await sql`UPDATE rides SET status='cancelled' WHERE status='open' AND pickup_time < NOW() - INTERVAL '20 minutes'`;
 const [passenger]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id} LIMIT 1`;
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 const isAdmin=await isAdminUser(c);
	const { limit, offset, q } = c.req.query();
	if (limit === undefined && offset === undefined && q === undefined) return c.json(await sql`SELECT "id"::text AS "id","driver_id"::text AS "driverId","passenger_id"::text AS "passengerId","rider_name" AS "riderName",(SELECT mobile FROM passenger_profiles WHERE passenger_profiles.id=rides.passenger_id) AS "riderPhone",(SELECT rating FROM passenger_profiles WHERE passenger_profiles.id=rides.passenger_id) AS "riderAverageRating",(SELECT rating FROM passenger_profiles WHERE passenger_profiles.id=rides.passenger_id) AS "passengerAverageRating",(SELECT name FROM drivers WHERE drivers.id=rides.driver_id) AS "driverName",(SELECT phone FROM drivers WHERE drivers.id=rides.driver_id) AS "driverPhone",(SELECT car_model FROM drivers WHERE drivers.id=rides.driver_id) AS "driverModel",(SELECT CASE WHEN NULLIF(trim(vehicle_brand),'') IS NOT NULL AND lower(trim(COALESCE(car_model,''))) LIKE lower(trim(vehicle_brand)) || ' %' THEN concat_ws(' ',car_model,model_year,vehicle_color) ELSE concat_ws(' ',vehicle_brand,car_model,model_year,vehicle_color) END FROM drivers WHERE drivers.id=rides.driver_id) AS "driverVehicleName",(SELECT car_number FROM drivers WHERE drivers.id=rides.driver_id) AS "driverNumberPlate",(SELECT photo FROM drivers WHERE drivers.id=rides.driver_id) AS "driverPhoto",(SELECT lat FROM drivers WHERE drivers.id=rides.driver_id) AS "driverLat",(SELECT lng FROM drivers WHERE drivers.id=rides.driver_id) AS "driverLng",(SELECT rating FROM drivers WHERE drivers.id=rides.driver_id) AS "driverAverageRating",(SELECT COUNT(*) FROM rides cr WHERE cr.driver_id=rides.driver_id AND cr.status='completed' AND cr.payment_status='received') AS "driverCompletedTrips",(SELECT CASE WHEN rides.payment_method='JazzCash' THEN jazzcash_number WHEN rides.payment_method='Easypaisa' THEN easypaisa_number ELSE NULL END FROM drivers WHERE drivers.id=rides.driver_id) AS "driverPaymentNumber","pickup_location_id" AS "pickupLocationId","dropoff_location_id" AS "dropoffLocationId","pickup_location_name" AS "pickupLocationName","dropoff_location_name" AS "dropoffLocationName",(SELECT lat FROM locations WHERE id::text=rides.pickup_location_id::text) AS "pickupLat",(SELECT lng FROM locations WHERE id::text=rides.pickup_location_id::text) AS "pickupLng",(SELECT lat FROM locations WHERE id::text=rides.dropoff_location_id::text) AS "dropoffLat",(SELECT lng FROM locations WHERE id::text=rides.dropoff_location_id::text) AS "dropoffLng",(SELECT name FROM locations WHERE id=rides.pending_dropoff_location_id) AS "pendingDropoffLocationName","pickup_time" AS "pickupTime","driver_arrived_at" AS "driverArrivedAt","passenger_coming_at" AS "passengerComingAt","car_type" AS "carType","fare","status","passenger_rating" AS "passengerRating","driver_rating" AS "driverRating","payment_method" AS "paymentMethod","estimated_distance_km" AS "estimatedDistanceKm","actual_distance_km" AS "actualDistanceKm","distance_source" AS "distanceSource","payment_status" AS "paymentStatus","tip_amount" AS "tipAmount","driver_message" AS "driverMessage","pending_dropoff_location_id"::text AS "pendingDropoffLocationId","pending_estimated_distance_km" AS "pendingEstimatedDistanceKm","pending_fare" AS "pendingFare","destination_change_status" AS "destinationChangeStatus","payment_issue_reason" AS "paymentIssueReason","admin_adjustment_reason" AS "adminAdjustmentReason","admin_original_distance_km" AS "adminOriginalDistanceKm","admin_original_fare" AS "adminOriginalFare",CASE WHEN rides.passenger_id=${passenger?.id??null} OR ${isAdmin} THEN ride_pin ELSE NULL END AS "ridePin",(ride_pin IS NOT NULL) AS "ridePinRequired","completed_at" AS "completedAt" FROM "rides" WHERE (${isAdmin} OR "passenger_id"=${passenger?.id??null} OR "driver_id"=${driver?.id??null}) ORDER BY "id" DESC`);
	const take = Math.min(Math.max(Math.floor(Number(limit)) || 50, 1), 500);

	const skip = Math.max(Math.floor(Number(offset)) || 0, 0);
	const find = (q ?? "").trim().toLowerCase();
	const [rows, counted] = await Promise.all([
		sql`SELECT "id"::text AS "id", "driver_id"::text AS "driverId", "rider_name" AS "riderName", "pickup_location_id" AS "pickupLocationId", "dropoff_location_id" AS "dropoffLocationId", "pickup_time" AS "pickupTime", "car_type" AS "carType", "fare", "status", "passenger_rating" AS "passengerRating", "driver_rating" AS "driverRating", "payment_method" AS "paymentMethod" FROM "rides" WHERE (${isAdmin} OR "passenger_id"=${passenger?.id??null} OR "driver_id"=${driver?.id??null}) AND (${find} = '' OR strpos(lower(concat_ws(' ', "rider_name", "pickup_location_id", "dropoff_location_id", "car_type", "status")), ${find}) > 0) ORDER BY "rides"."id" DESC LIMIT ${take} OFFSET ${skip}`,
		sql`SELECT count(*) AS total FROM "rides" WHERE (${isAdmin} OR "passenger_id"=${passenger?.id??null} OR "driver_id"=${driver?.id??null}) AND (${find} = '' OR strpos(lower(concat_ws(' ', "rider_name", "pickup_location_id", "dropoff_location_id", "car_type", "status")), ${find}) > 0)`,
	]);
	return c.json({ rows, total: Number(counted[0]?.total ?? 0) });
});
app.get("/app-api/rides/by/driver_id/:value", async (c) => {
 const user=auth(c).user();if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);
	const v = c.req.param("value");
	if (!/^\\d+$/.test(v)) return c.json([]);
	const sql = neon(c.env.DATABASE_URL);
	return c.json(await sql`SELECT "id"::text AS "id", "driver_id"::text AS "driverId", "rider_name" AS "riderName", "pickup_location_id" AS "pickupLocationId", "dropoff_location_id" AS "dropoffLocationId", "pickup_time" AS "pickupTime", "car_type" AS "carType", "fare", "status", "passenger_rating" AS "passengerRating", "driver_rating" AS "driverRating" FROM "rides" WHERE "driver_id" = ${v}::bigint ORDER BY "rides"."id" DESC`);
});
app.get("/app-api/rides/by/pickup_location_id/:value", async (c) => {
 const user=auth(c).user();if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);
	const v = c.req.param("value");
	const sql = neon(c.env.DATABASE_URL);
	return c.json(await sql`SELECT "id"::text AS "id", "driver_id"::text AS "driverId", "rider_name" AS "riderName", "pickup_location_id" AS "pickupLocationId", "dropoff_location_id" AS "dropoffLocationId", "pickup_time" AS "pickupTime", "car_type" AS "carType", "fare", "status", "passenger_rating" AS "passengerRating", "driver_rating" AS "driverRating" FROM "rides" WHERE "pickup_location_id" = ${v} ORDER BY "rides"."id" DESC`);
});
app.get("/app-api/rides/by/dropoff_location_id/:value", async (c) => {
 const user=auth(c).user();if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);
	const v = c.req.param("value");
	const sql = neon(c.env.DATABASE_URL);
	return c.json(await sql`SELECT "id"::text AS "id", "driver_id"::text AS "driverId", "rider_name" AS "riderName", "pickup_location_id" AS "pickupLocationId", "dropoff_location_id" AS "dropoffLocationId", "pickup_time" AS "pickupTime", "car_type" AS "carType", "fare", "status", "passenger_rating" AS "passengerRating", "driver_rating" AS "driverRating" FROM "rides" WHERE "dropoff_location_id" = ${v} ORDER BY "rides"."id" DESC`);
});
app.get("/app-api/passengers/me", async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL);const [row]=await sql`SELECT id::text AS id,name,mobile,photo,rating FROM passenger_profiles WHERE user_id=${user.id} LIMIT 1`;return c.json(row??null);});
app.get("/app-api/account/preferred-mode",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL);const [row]=await sql`SELECT preferred_mode AS mode FROM account_preferences WHERE user_id=${user.id} LIMIT 1`;return c.json({mode:row?.mode==="driver"?"driver":"passenger"});});
app.patch("/app-api/account/preferred-mode",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json();if(b.mode!=="driver"&&b.mode!=="passenger")return c.json({error:"Invalid mode."},400);const sql=neon(c.env.DATABASE_URL);const [row]=await sql`INSERT INTO account_preferences(user_id,preferred_mode,updated_at) VALUES(${user.id},${b.mode},NOW()) ON CONFLICT(user_id) DO UPDATE SET preferred_mode=EXCLUDED.preferred_mode,updated_at=NOW() RETURNING preferred_mode AS mode`;return c.json({mode:row.mode});});
app.get("/app-api/passenger/auto-accept",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL);const [row]=await sql`SELECT auto_accept_driver AS enabled FROM passenger_profiles WHERE user_id=${user.id} LIMIT 1`;return c.json({enabled:row?.enabled===true});});
app.patch("/app-api/passenger/auto-accept",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json();if(typeof b.enabled!=="boolean")return c.json({error:"Choose ON or OFF."},400);const sql=neon(c.env.DATABASE_URL);const [row]=await sql`UPDATE passenger_profiles SET auto_accept_driver=${b.enabled} WHERE user_id=${user.id} RETURNING auto_accept_driver AS enabled`;if(!row)return c.json({error:"Passenger profile not found."},404);return c.json({enabled:row.enabled===true});});
app.post("/app-api/passengers", async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json();if(!b.name?.trim()||!b.mobile?.trim())return c.json({error:"Name and mobile number are required"},400);const sql=neon(c.env.DATABASE_URL);const [row]=await sql`INSERT INTO passenger_profiles(user_id,name,mobile) VALUES(${user.id},${b.name.trim()},${b.mobile.trim()}) ON CONFLICT(user_id) WHERE user_id IS NOT NULL DO UPDATE SET name=EXCLUDED.name,mobile=EXCLUDED.mobile RETURNING id::text AS id,name,mobile,photo`;await sql`UPDATE drivers SET name=${row.name},phone=${row.mobile} WHERE id IN (SELECT id FROM drivers WHERE phone IN (SELECT phone FROM driver_applications WHERE applicant_user_id=${user.id}))`;await sql`UPDATE driver_applications SET name=${row.name},phone=${row.mobile},updated_at=NOW() WHERE applicant_user_id=${user.id}`;return c.json(row,201);});
app.get("/app-api/ride-pricing", async (c) => {
 const sql=neon(c.env.DATABASE_URL);
 return c.json(await sql`SELECT vehicle_type AS "vehicleType",minimum_fare AS "minimumFare" FROM ride_pricing ORDER BY CASE vehicle_type WHEN 'Bike' THEN 1 WHEN 'Rickshaw' THEN 2 WHEN 'Mini' THEN 3 WHEN 'AC' THEN 4 ELSE 5 END`);
});
app.get("/app-api/passenger/saved-locations",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL);
 const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id}`;if(!person)return c.json([]);
 return c.json(await sql`SELECT l.id::text AS id,l.name,l.area,l.lat,l.lng,s.label FROM passenger_saved_locations s JOIN locations l ON l.id=s.location_id WHERE s.passenger_id=${String(person.id)}::bigint ORDER BY s.created_at DESC`);
});
app.post("/app-api/passenger/saved-locations",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json(),sql=neon(c.env.DATABASE_URL);
 const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id}`;if(!person)return c.json({error:"Passenger profile required."},403);
 const [loc]=await sql`SELECT id FROM locations WHERE id=${String(b.locationId)}::bigint AND (owner_user_id=${user.id} OR owner_user_id IS NULL)`;if(!loc)return c.json({error:"Location not found."},404);
 const [row]=await sql`INSERT INTO passenger_saved_locations(passenger_id,location_id,label) VALUES(${String(person.id)}::bigint,${String(loc.id)}::bigint,${String(b.label??"Saved place").slice(0,60)}) ON CONFLICT(passenger_id,location_id) DO UPDATE SET label=EXCLUDED.label RETURNING id::text AS id,location_id::text AS "locationId",label`;
 return c.json(row,201);
});
app.get("/app-api/admin/ride-pricing",async(c)=>{const user=auth(c).user();if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);const sql=neon(c.env.DATABASE_URL);return c.json(await sql`SELECT vehicle_type AS "vehicleType",minimum_fare AS "minimumFare",base_fare AS "baseFare",per_km AS "perKm" FROM ride_pricing ORDER BY CASE vehicle_type WHEN 'Bike' THEN 1 WHEN 'Rickshaw' THEN 2 WHEN 'Mini' THEN 3 WHEN 'AC' THEN 4 ELSE 5 END`);});
app.post("/app-api/ride-quote",async(c)=>{const b=await c.req.json(),vehicleType=String(b.vehicleType??""),km=Number(b.distanceKm);if(!["Bike","Rickshaw","Mini","AC","Premium"].includes(vehicleType))return c.json({error:"Choose a valid vehicle."},400);if(!Number.isFinite(km)||km<=0||km>1000)return c.json({error:"Road distance unavailable."},400);const sql=neon(c.env.DATABASE_URL);const [rate]=await sql`SELECT base_fare AS "baseFare",per_km AS "perKm",minimum_fare AS "minimumFare" FROM ride_pricing WHERE vehicle_type=${vehicleType}`;if(!rate)return c.json({error:"Pricing unavailable."},400);const fare=Math.max(Number(rate.minimumFare),Math.round((Number(rate.baseFare??0)+km*Number(rate.perKm))/5)*5);return c.json({distanceKm:km,fare,distanceSource:"road"});});
app.post("/app-api/route-diagnostic",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json();console.error("[Capital Rider route diagnostic]",{user:user.email,detail:String(b.detail??"").slice(0,1000),pickup:String(b.pickup??"").slice(0,160),dropoff:String(b.dropoff??"").slice(0,160),at:new Date().toISOString()});return c.json({ok:true});});
app.patch("/app-api/ride-pricing/:vehicleType", async (c) => {
 const user=auth(c).user();if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);
 const b=await c.req.json(),sql=neon(c.env.DATABASE_URL),type=c.req.param("vehicleType");
 const minimum=Number(b.minimumFare),base=Number(b.baseFare),rate=Number(b.perKm);
 if(!["Bike","Rickshaw","Mini","AC","Premium"].includes(type)||![minimum,base,rate].every(n=>Number.isFinite(n)&&n>=0&&n<=9999999999)||minimum<=0)return c.json({error:"Enter valid base, per-km and minimum fares."},400);
 const [row]=await sql`UPDATE ride_pricing SET minimum_fare=${minimum},base_fare=${base},per_km=${rate},updated_at=now() WHERE vehicle_type=${type} RETURNING vehicle_type AS "vehicleType",minimum_fare AS "minimumFare",base_fare AS "baseFare",per_km AS "perKm"`;
 return row?c.json(row):c.json({error:"Vehicle rate not found."},404);
});
app.get("/app-api/payment-methods",async(c)=>{return c.json({available:["Cash","JazzCash","Easypaisa"],directPayment:true});});
app.post("/app-api/rides", async (c) => {
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const b=await c.req.json(),sql=neon(c.env.DATABASE_URL);const [service]=await sql`SELECT enabled FROM service_controls WHERE service_key='local_rides'`;if(service?.enabled===false)return c.json({error:"Local rides are temporarily paused by Admin."},503);await ensureRideLocationNameSchema(sql);
 const [p]=await sql`SELECT minimum_fare AS "minimumFare",base_fare AS "baseFare",per_km AS "perKm" FROM ride_pricing WHERE vehicle_type=${b.carType}`;if(!p)return c.json({error:"Invalid vehicle type"},400);const [commissionSetting]=await sql`SELECT commission_percent FROM wallet_settings WHERE id=1`;const commissionSnapshot=Number(commissionSetting?.commission_percent??0);
 const paymentMethod=String(b.paymentMethod??"Cash");if(!["Cash","JazzCash","Easypaisa"].includes(paymentMethod))return c.json({error:"Choose Cash, JazzCash or Easypaisa."},400);const requestedPickupTime=b.scheduledAt?new Date(String(b.scheduledAt)):new Date();if(!Number.isFinite(requestedPickupTime.getTime())||requestedPickupTime.getTime()<Date.now()-60000||requestedPickupTime.getTime()>Date.now()+30*24*60*60*1000)return c.json({error:"Choose a valid departure time within the next 30 days."},400);
 const [person]=await sql`SELECT id,name FROM passenger_profiles WHERE user_id=${user.id}`;
 if(!person||person.name!==b.riderName?.trim())return c.json({error:"Complete your passenger profile first."},400);
 const [a]=await sql`SELECT lat,lng,name FROM locations WHERE id=${String(b.pickupLocationId)}::bigint`;
 const [z]=await sql`SELECT lat,lng,name FROM locations WHERE id=${String(b.dropoffLocationId)}::bigint`;
 if(!a||!z||a.lat==null||a.lng==null||z.lat==null||z.lng==null)return c.json({error:"Pickup/drop-off coordinates unavailable"},400);if(String(b.pickupLocationId)===String(b.dropoffLocationId)||geoDistanceKm(Number(a.lat),Number(a.lng),Number(z.lat),Number(z.lng))<=0.03)return c.json({error:"Pickup and drop-off cannot be the same location. Please choose a different destination."},400);
 const km=Number(b.distanceKm);if(!Number.isFinite(km)||km<=0||km>1000||!(b.routeProvider==="OSRM"||b.routeProvider==="Valhalla"))return c.json({error:"Road route is temporarily unavailable. Please try again."},400);const rad=(v:number)=>v*Math.PI/180,lat1=rad(Number(a.lat)),lat2=rad(Number(z.lat)),dLat=lat2-lat1,dLng=rad(Number(z.lng)-Number(a.lng)),h=Math.sin(dLat/2)**2+Math.cos(lat1)*Math.cos(lat2)*Math.sin(dLng/2)**2,straightKm=6371*2*Math.atan2(Math.sqrt(h),Math.sqrt(1-h));if(km+0.2<straightKm||km>Math.max(100,straightKm*8))return c.json({error:"Road route is temporarily unavailable. Please try again."},400);
 const floor:Record<string,number>={Bike:80,Rickshaw:120,Mini:180,AC:280,Premium:400};
 const suggestedFare=Math.max(floor[b.carType]??Number(p.minimumFare),Number(p.minimumFare),Math.round((Number(p.baseFare??0)+km*Number(p.perKm))/5)*5);
 const minOffer=Math.max(floor[b.carType]??0,Math.ceil((suggestedFare*.8)/5)*5);
 const fare=b.requestedFare===undefined||b.requestedFare===null||b.requestedFare===""?suggestedFare:Number(b.requestedFare);
 if(!Number.isInteger(fare)||fare%5!==0||fare<minOffer)return c.json({error:`Kiraya kam az kam Rs. ${minOffer} hona chahiye.`},400);
 const [pinSetting]=await sql`SELECT enabled FROM service_controls WHERE service_key='ride_pin'`;const ridePin=pinSetting?.enabled===true?String(crypto.getRandomValues(new Uint32Array(1))[0]%9000+1000):null;
 const [row]=await sql`INSERT INTO rides(driver_id,rider_name,pickup_location_id,dropoff_location_id,pickup_location_name,dropoff_location_name,pickup_time,car_type,fare,requested_fare,status,passenger_id,payment_method,estimated_distance_km,base_fare,per_km_rate,minimum_fare,payment_status,driver_message,commission_percent_snapshot,ride_pin) VALUES(NULL,${person.name},${String(b.pickupLocationId)},${String(b.dropoffLocationId)},${String(b.pickupLocationName??a.name)},${String(b.dropoffLocationName??z.name)},${requestedPickupTime.toISOString()},${b.carType},${fare},${fare},'open',${person.id},${paymentMethod},${km},${Number(p.baseFare)},${Number(p.perKm)},${Number(p.minimumFare)},'not_due',${String(b.driverMessage??"").trim().slice(0,1000)},${commissionSnapshot},${ridePin}) RETURNING id::text AS id,driver_id::text AS "driverId",passenger_id::text AS "passengerId",rider_name AS "riderName",pickup_location_id AS "pickupLocationId",dropoff_location_id AS "dropoffLocationId",pickup_location_name AS "pickupLocationName",dropoff_location_name AS "dropoffLocationName",pickup_time AS "pickupTime",car_type AS "carType",fare,status,estimated_distance_km AS "estimatedDistanceKm",payment_status AS "paymentStatus",ride_pin AS "ridePin"`;
 const onlineDrivers=await sql`SELECT d.id,d.car_type AS "carType",d.car_model AS "carModel",d.lat,d.lng,da.applicant_user_id AS "userId" FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.status='approved' AND d.approval_status='approved' AND d.availability='available' AND d.accepts_rides=TRUE AND d.lat IS NOT NULL AND d.lng IS NOT NULL`;
 const radius=dispatchRadius(onlineDrivers,Number(a.lat),Number(a.lng),b.carType);
 const targets=onlineDrivers.filter(d=>{const cls=dispatchClass(d.carType,d.carModel),allowed=cls==="AC"?["AC","Mini"]:[cls];return radius>0&&allowed.includes(b.carType)&&geoDistanceKm(Number(d.lat),Number(d.lng),Number(a.lat),Number(a.lng))<=radius;});
 await Promise.all(targets.map(d=>publishRidePush(c.env,d.userId,"New ride available","A new "+b.carType+" ride is available near you.","/driver","new-ride-"+row.id)));
 return c.json(row,201);
});
app.post("/app-api/rides/:id/offers",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const b=await c.req.json(),fare=Number(b.fare),sql=neon(c.env.DATABASE_URL),id=c.req.param("id");const [service]=await sql`SELECT enabled FROM service_controls WHERE service_key='local_rides'`;if(service?.enabled===false)return c.json({error:'Local rides are temporarily paused by Admin.'},503);
 if(!Number.isInteger(fare)||fare<1||fare>1000000)return c.json({error:"Enter a valid whole-rupee fare."},400);
 const [driver]=await sql`SELECT d.id,d.car_type AS "carType",d.car_model AS "carModel",d.availability,d.lat,d.lng,d.jazzcash_number AS "jazzCashNumber",d.easypaisa_number AS "easypaisaNumber",d.accepts_rides AS "acceptsRides" FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!driver)return c.json({error:"Approved driver profile required."},403);
 const [ride]=await sql`SELECT r.car_type AS "carType",r.status,r.driver_id AS "driverId",r.fare AS "passengerFare",r.payment_method AS "paymentMethod",l.lat AS "pickupLat",l.lng AS "pickupLng" FROM rides r JOIN locations l ON l.id::text=r.pickup_location_id::text WHERE r.id=${id}::bigint AND r.status='open' AND r.driver_id IS NULL AND r.pickup_time >= NOW()-INTERVAL '20 minutes'`;
 if(!ride||ride.status!=="open"||ride.driverId!==null)return c.json({error:"This ride is no longer open."},409);
 if(driver.availability!=="available")return c.json({error:"آپ Offline ہیں۔ نئی سواری کی آفر نہیں بھیج سکتے۔"},403);if(driver.acceptsRides!==true)return c.json({error:"Passenger rides are turned off in your Service Preferences."},403);
 if(driver.lat==null||driver.lng==null||ride.pickupLat==null||ride.pickupLng==null)return c.json({error:"اپنی موجودہ لوکیشن آن کریں تاکہ 3 کلومیٹر کے اندر کی سواریاں دکھائی جا سکیں۔"},403);
 const onlineDrivers=await sql`SELECT d.id,d.car_type AS "carType",d.car_model AS "carModel",d.lat,d.lng FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.status='approved' AND d.approval_status='approved' AND d.availability='available' AND d.lat IS NOT NULL AND d.lng IS NOT NULL`;
 const radius=dispatchRadius(onlineDrivers,Number(ride.pickupLat),Number(ride.pickupLng),ride.carType),kmAway=geoDistanceKm(Number(driver.lat),Number(driver.lng),Number(ride.pickupLat),Number(ride.pickupLng));
 if(!radius||kmAway>radius)return c.json({error:"یہ سواری اس وقت آپ کے لیے دستیاب نہیں۔ ڈرائیور کی حد 3، پھر 5 اور پھر 7 کلومیٹر تک خودکار طور پر بڑھتی ہے۔"},403);
 const rideType=String(ride.carType??"").toLowerCase(),minimumFare=rideType.includes("bike")?80:rideType.includes("rickshaw")?120:rideType.includes("mini")?180:rideType.includes("ac")?280:rideType.includes("premium")?400:80;if(fare<minimumFare)return c.json({error:`${ride.carType} ka minimum fare Rs. ${minimumFare} hai.`},400);if(fare>Math.floor(Number(ride.passengerFare)*1.3))return c.json({error:`Driver passenger ke kiraye se 30% se zyada nahi maang sakta. Hadd Rs. ${Math.floor(Number(ride.passengerFare)*1.3)} hai.`},400);
 const normalize=(v:string)=>{const s=(v??"").toLowerCase().trim();const classes:Record<string,string>={bike:"Bike",rickshaw:"Rickshaw",mini:"Mini",ac:"AC",premium:"Premium"};if(classes[s])return classes[s];if(s.includes("alto")||s.includes("cultus")||s.includes("wagon r")||s.includes("mehran"))return "Mini";if(s.includes("corolla")||s.includes("honda city")||s.includes("yaris")||s.includes("prius")||s.includes("civic"))return "AC";return v;};

 const cls=normalize(driver.carType||driver.carModel),allowed=cls==="AC"?["AC","Mini"]:[cls];if(!allowed.includes(ride.carType))return c.json({error:"Your vehicle is not compatible with this ride."},403);
 const [busyCourier]=await sql`SELECT id FROM courier_orders WHERE driver_id=${String(driver.id)}::bigint AND status IN ('accepted','picked_up') LIMIT 1`;if(busyCourier)return c.json({error:"Complete your active courier delivery before accepting a passenger ride."},409);
 const [row]=await sql`INSERT INTO ride_offers(ride_id,driver_id,fare,status) VALUES(${id}::bigint,${String(driver.id)}::bigint,${fare},'pending') ON CONFLICT(ride_id,driver_id) DO UPDATE SET fare=EXCLUDED.fare,status='pending',created_at=NOW(),updated_at=NOW() WHERE ride_offers.status<>'selected' RETURNING id::text AS id,ride_id::text AS "rideId",driver_id::text AS "driverId",fare,status`;
 if(!row)return c.json({error:"Your offer has already been selected."},409);
 const [pref]=await sql`SELECT pp.auto_accept_driver AS enabled,pp.user_id AS "userId" FROM rides r JOIN passenger_profiles pp ON pp.id=r.passenger_id WHERE r.id=${id}::bigint`;
 if(pref?.enabled===true&&Number(fare)===Number(ride.passengerFare)){const [busy]=await sql`SELECT id FROM rides WHERE driver_id=${String(driver.id)}::bigint AND id<>${id}::bigint AND (status IN ('driver assigned','on trip') OR (status='completed' AND payment_status IN ('pending','disputed'))) LIMIT 1`;if(!busy){const [selected]=await sql`UPDATE rides SET driver_id=${String(driver.id)}::bigint,fare=${fare},status='driver assigned' WHERE id=${id}::bigint AND status='open' AND driver_id IS NULL AND pickup_time >= NOW()-INTERVAL '20 minutes' RETURNING id::text AS id`;if(selected){await sql`UPDATE ride_offers SET status=CASE WHEN id=${row.id}::bigint THEN 'selected' ELSE 'rejected' END,updated_at=NOW() WHERE ride_id=${id}::bigint AND status='pending'`;await publishRidePush(c.env,pref?.userId,"Driver assigned","A driver has automatically accepted your ride.","/","ride-assigned-"+id);return c.json({...row,status:"selected",autoAccepted:true},201);}}}
 await publishRidePush(c.env,pref?.userId,"New driver offer","A driver has sent an offer of Rs. "+fare+". Tap to review it.","/","ride-offer-"+id);
 return c.json({...row,autoAccepted:false},201);
});
app.get("/app-api/driver/pending-offer",async(c)=>{
 const user=auth(c).user();if(!user)return c.json(null,401);const sql=neon(c.env.DATABASE_URL);
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!driver)return c.json(null);
 await sql`UPDATE ride_offers SET status='expired',updated_at=NOW() WHERE status='pending' AND created_at<=NOW()-INTERVAL '30 seconds' AND ride_id IN (SELECT id FROM rides WHERE status='open')`;
 const [offer]=await sql`SELECT o.id::text AS id,o.ride_id::text AS "rideId",o.fare,o.created_at AS "createdAt" FROM ride_offers o JOIN rides r ON r.id=o.ride_id WHERE o.driver_id=${String(driver.id)}::bigint AND o.status='pending' AND r.status='open' AND o.created_at>NOW()-INTERVAL '30 seconds' AND r.pickup_time>=NOW()-INTERVAL '20 minutes' ORDER BY o.created_at DESC LIMIT 1`;
 return c.json(offer??null);
});
app.get("/app-api/passenger/offers",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL);
 const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id}`;if(!person)return c.json([]);
 await sql`UPDATE ride_offers SET status='expired',updated_at=NOW() WHERE status='pending' AND created_at<=NOW()-INTERVAL '30 seconds' AND ride_id IN (SELECT id FROM rides WHERE status='open')`;
 return c.json(await sql`SELECT o.id::text AS id,o.ride_id::text AS "rideId",o.driver_id::text AS "driverId",o.fare,o.status,o.created_at AS "createdAt",d.name AS "driverName",d.car_type AS "carType",d.car_model AS "carModel",d.car_number AS "carNumber",d.rating AS rating,d.photo AS photo,d.lat AS "driverLat",d.lng AS "driverLng",(SELECT COUNT(*) FROM rides cr WHERE cr.driver_id=d.id AND cr.status='completed' AND cr.payment_status='received') AS "completedTrips",CASE WHEN d.lat IS NOT NULL AND d.lng IS NOT NULL AND p.lat IS NOT NULL AND p.lng IS NOT NULL THEN 6371*2*ASIN(SQRT(POWER(SIN(RADIANS((p.lat-d.lat)/2)),2)+COS(RADIANS(d.lat))*COS(RADIANS(p.lat))*POWER(SIN(RADIANS((p.lng-d.lng)/2)),2))) ELSE NULL END AS "pickupDistanceKm" FROM ride_offers o JOIN rides r ON r.id=o.ride_id JOIN drivers d ON d.id=o.driver_id JOIN locations p ON p.id::text=r.pickup_location_id::text WHERE r.passenger_id=${String(person.id)}::bigint AND r.status='open' AND r.pickup_time>=NOW()-INTERVAL '20 minutes' AND o.status='pending' ORDER BY "pickupDistanceKm" ASC NULLS LAST,o.created_at ASC`);
});
app.post("/app-api/rides/:id/reject",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const sql=neon(c.env.DATABASE_URL),id=c.req.param("id");
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!driver)return c.json({error:"Approved driver profile required."},403);
 const [ride]=await sql`SELECT fare FROM rides WHERE id=${id}::bigint AND status='open' AND driver_id IS NULL AND pickup_time>=NOW()-INTERVAL '20 minutes'`;
 if(!ride)return c.json({error:"This ride is no longer available."},409);
 const [row]=await sql`INSERT INTO ride_offers(ride_id,driver_id,fare,status) VALUES(${id}::bigint,${String(driver.id)}::bigint,${Number(ride.fare)},'rejected') ON CONFLICT(ride_id,driver_id) DO UPDATE SET status='rejected',updated_at=NOW() WHERE ride_offers.status<>'selected' RETURNING id::text AS id,status`;
 if(!row)return c.json({error:"This ride has already been selected."},409);
 return c.json(row);
});
app.get("/app-api/rides/:id/offers",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL),id=c.req.param("id");
 await sql`UPDATE ride_offers SET status='expired',updated_at=NOW() WHERE ride_id=${id}::bigint AND status='pending' AND created_at<=NOW()-INTERVAL '30 seconds'`;
 const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id}`;
 const [ride]=await sql`SELECT passenger_id AS "passengerId",status FROM rides WHERE id=${id}::bigint`;
 if(!person||!ride||String(ride.passengerId)!==String(person.id))return c.json({error:"Ride not found for this passenger."},403);
 return c.json(await sql`SELECT o.id::text AS id,o.ride_id::text AS "rideId",o.driver_id::text AS "driverId",o.fare,o.status,o.created_at AS "createdAt",d.name AS "driverName",d.car_type AS "carType",d.car_model AS "carModel",d.car_number AS "carNumber",d.phone AS "driverPhone",d.rating AS rating,d.photo AS photo,d.lat AS "driverLat",d.lng AS "driverLng",(SELECT COUNT(*) FROM rides cr WHERE cr.driver_id=d.id AND cr.status='completed' AND cr.payment_status='received') AS "completedTrips",CASE WHEN d.lat IS NOT NULL AND d.lng IS NOT NULL AND p.lat IS NOT NULL AND p.lng IS NOT NULL THEN 6371*2*ASIN(SQRT(POWER(SIN(RADIANS((p.lat-d.lat)/2)),2)+COS(RADIANS(d.lat))*COS(RADIANS(p.lat))*POWER(SIN(RADIANS((p.lng-d.lng)/2)),2))) ELSE NULL END AS "pickupDistanceKm" FROM ride_offers o JOIN drivers d ON d.id=o.driver_id JOIN rides r ON r.id=o.ride_id JOIN locations p ON p.id::text=r.pickup_location_id::text WHERE o.ride_id=${id}::bigint AND r.status='open' AND r.pickup_time>=NOW()-INTERVAL '20 minutes' AND o.status='pending' ORDER BY "pickupDistanceKm" ASC NULLS LAST,o.created_at ASC`);
});
app.post("/app-api/rides/:id/offers/:offerId/select",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL),id=c.req.param("id"),offerId=c.req.param("offerId");const [service]=await sql`SELECT enabled FROM service_controls WHERE service_key='local_rides'`;if(service?.enabled===false)return c.json({error:'Local rides are temporarily paused by Admin.'},503);
 const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id}`;if(!person)return c.json({error:"Passenger profile not found."},403);
 const [offer]=await sql`SELECT o.driver_id AS "driverId",o.fare,r.fare AS "passengerFare",r.payment_method AS "paymentMethod",d.jazzcash_number AS "jazzCashNumber",d.easypaisa_number AS "easypaisaNumber",da.applicant_user_id AS "driverUserId",o.created_at AS "createdAt" FROM ride_offers o JOIN rides r ON r.id=o.ride_id JOIN drivers d ON d.id=o.driver_id LEFT JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') AND da.status='approved' WHERE o.id=${offerId}::bigint AND o.ride_id=${id}::bigint AND o.status='pending' AND o.created_at>NOW()-INTERVAL '30 seconds' AND r.status='open' AND r.pickup_time>=NOW()-INTERVAL '20 minutes'`;if(!offer)return c.json({error:"This driver offer is no longer available."},409);
 if(Number(offer.fare)>Math.floor(Number(offer.passengerFare)*1.3))return c.json({error:"Driver offer passenger fare se 30% zyada hai."},409);
 const [busy]=await sql`SELECT id FROM rides WHERE driver_id=${String(offer.driverId)}::bigint AND (status IN ('driver assigned','on trip') OR (status='completed' AND payment_status IN ('pending','disputed'))) LIMIT 1`;if(busy)return c.json({error:"This driver is busy with another ride."},409);
 const [row]=await sql`UPDATE rides SET driver_id=${String(offer.driverId)}::bigint,fare=${Number(offer.fare)},status='driver assigned' WHERE id=${id}::bigint AND passenger_id=${String(person.id)}::bigint AND status='open' AND driver_id IS NULL AND pickup_time>=NOW()-INTERVAL '20 minutes' RETURNING id::text AS id,driver_id::text AS "driverId",fare,status`;
 if(!row)return c.json({error:"Another driver has already accepted this ride."},409);
 await sql`UPDATE ride_offers SET status=CASE WHEN id=${offerId}::bigint THEN 'selected' ELSE 'rejected' END,updated_at=NOW() WHERE ride_id=${id}::bigint AND status='pending'`;
 await publishRidePush(c.env,offer.driverUserId,"Offer accepted","The passenger accepted your ride offer. Open Capital Rider for details.","/driver","offer-accepted-"+id);
 return c.json(row);
});
app.get("/app-api/rides/:id/messages",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL),id=c.req.param("id");
 const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id}`;
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 const [ride]=await sql`SELECT passenger_id AS "passengerId",driver_id AS "driverId" FROM rides WHERE id=${id}::bigint`;
 if(!ride||(!(person&&String(ride.passengerId)===String(person.id))&&!(driver&&String(ride.driverId)===String(driver.id))))return c.json({error:"Ride not found for this account."},403);
 return c.json(await sql`SELECT id::text AS id,ride_id::text AS "rideId",body,sender_user_id=${user.id} AS mine,created_at AS "createdAt" FROM ride_messages WHERE ride_id=${id}::bigint ORDER BY created_at ASC LIMIT 200`);
});
app.post("/app-api/rides/:id/messages",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json(),body=String(b.body??"").trim(),sql=neon(c.env.DATABASE_URL),id=c.req.param("id");
 if(!body||body.length>1000)return c.json({error:"Message must be 1–1000 characters."},400);
 const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id}`;
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 const [ride]=await sql`SELECT passenger_id AS "passengerId",driver_id AS "driverId",status FROM rides WHERE id=${id}::bigint`;
 if(!ride||(!(person&&String(ride.passengerId)===String(person.id))&&!(driver&&String(ride.driverId)===String(driver.id))))return c.json({error:"Ride not found for this account."},403);
 if(!["driver assigned","on trip"].includes(ride.status))return c.json({error:"Messages are available only while the ride is active."},409);
 const [row]=await sql`INSERT INTO ride_messages(ride_id,sender_user_id,body) VALUES(${id}::bigint,${user.id},${body}) RETURNING id::text AS id,ride_id::text AS "rideId",body,created_at AS "createdAt"`;
 return c.json(row,201);
});
app.post("/app-api/rides/:id/tip",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json(),amount=Number(b.amount),sql=neon(c.env.DATABASE_URL),id=c.req.param("id");
 if(!Number.isInteger(amount)||amount<1||amount>100000)return c.json({error:"Enter a tip between Rs. 1 and Rs. 100,000."},400);
 const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id}`;if(!person)return c.json({error:"Passenger profile not found."},403);
 const [row]=await sql`UPDATE rides SET tip_amount=${amount} WHERE id=${id}::bigint AND passenger_id=${String(person.id)}::bigint AND status='completed' AND payment_status='received' RETURNING id::text AS id,tip_amount AS "tipAmount"`;
 if(!row)return c.json({error:"A tip can be added only to your completed, paid ride."},409);
 await sql`INSERT INTO ride_tips(ride_id,passenger_id,driver_id,amount) SELECT id,passenger_id,driver_id,${amount} FROM rides WHERE id=${id}::bigint ON CONFLICT(ride_id,passenger_id) DO UPDATE SET amount=EXCLUDED.amount`;
 return c.json(row);
});
app.post("/app-api/rides/:id/cancel",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const body=await c.req.json().catch(()=>({})),reason=String(body.reason??"").trim().slice(0,300);
 const sql=neon(c.env.DATABASE_URL),id=c.req.param("id");
 const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id}`;
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 const [ride]=await sql`SELECT id,driver_id AS "driverId",passenger_id AS "passengerId",status FROM rides WHERE id=${id}::bigint`;
 if(!ride)return c.json({error:"Ride not found."},404);
 const passengerOwns=person&&String(ride.passengerId)===String(person.id);
 const driverOwns=driver&&String(ride.driverId)===String(driver.id);
 if(!passengerOwns&&!driverOwns)return c.json({error:"This ride does not belong to your account."},403);
 if(!["open","driver assigned"].includes(ride.status))return c.json({error:"Only a ride that has not started can be cancelled."},409);
 const [row]=await sql`UPDATE rides SET status='cancelled',driver_message=CASE WHEN ${reason}='' THEN driver_message ELSE COALESCE(driver_message,'')||CASE WHEN COALESCE(driver_message,'')='' THEN '' ELSE ' · ' END||'Cancellation reason: '||${reason} END WHERE id=${id}::bigint AND status IN ('open','driver assigned') RETURNING id::text AS id,status,driver_id AS "driverId"`;
 if(!row)return c.json({error:"Ride could not be cancelled."},409);
 await sql`UPDATE ride_offers SET status='rejected',updated_at=NOW() WHERE ride_id=${id}::bigint AND status='pending'`;
 if(row.driverId)await sql`UPDATE drivers SET availability='available' WHERE id=${String(row.driverId)}::bigint AND NOT EXISTS(SELECT 1 FROM rides WHERE driver_id=${String(row.driverId)}::bigint AND id<>${id}::bigint AND status IN ('driver assigned','on trip'))`;
 if(passengerOwns&&row.driverId){const [target]=await sql`SELECT da.applicant_user_id AS "userId" FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') AND da.status='approved' WHERE d.id=${String(row.driverId)}::bigint LIMIT 1`;await publishRidePush(c.env,target?.userId,"Ride cancelled","The passenger cancelled this ride.","/driver","ride-cancelled-"+id);}
 if(driverOwns){const [target]=await sql`SELECT user_id AS "userId" FROM passenger_profiles WHERE id=${String(ride.passengerId)}::bigint`;await publishRidePush(c.env,target?.userId,"Ride cancelled","The driver cancelled your ride. Please request another driver.","/","ride-cancelled-"+id);}
 return c.json({id:row.id,status:row.status});
});
app.post("/app-api/rides/:id/complete", async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const sql=neon(c.env.DATABASE_URL),id=c.req.param("id");
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!driver)return c.json({error:"Approved driver profile not found."},403);
 const [ride]=await sql`SELECT status,driver_id,estimated_distance_km,fare FROM rides WHERE id=${id}::bigint`;
 if(!ride||String(ride.driver_id)!==String(driver.id)||ride.status!=='on trip')return c.json({error:"This is not your active ride."},409);
 const distance=Number(ride.estimated_distance_km);
 if(!Number.isFinite(distance)||distance<=0)return c.json({error:"The fixed booking distance is unavailable. Please contact Admin; no zero-distance fare was created."},409);
 const source="booking_fixed";
 const [row]=await sql`UPDATE rides SET status='completed',completed_at=NOW(),payment_status='pending',actual_distance_km=${distance},distance_source=${source} WHERE id=${id}::bigint AND driver_id=${String(driver.id)}::bigint AND status='on trip' RETURNING id::text AS id,status,payment_status AS "paymentStatus",actual_distance_km AS "actualDistanceKm",distance_source AS "distanceSource",estimated_distance_km AS "estimatedDistanceKm",fare`;
 return row?c.json(row):c.json({error:"Could not complete this ride."},409);
});
app.post("/app-api/rides/:id/destination-proposal",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const b=await c.req.json(),sql=neon(c.env.DATABASE_URL),id=c.req.param("id"),dropId=String(b.dropoffLocationId??"");
 if(!/^\d+$/.test(dropId))return c.json({error:"Choose a valid new destination."},400);
 const [driver]=await sql`SELECT d.id,d.lat,d.lng FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!driver)return c.json({error:"Approved driver profile not found."},403);
 const [ride]=await sql`SELECT car_type,status,driver_id,base_fare,per_km_rate,minimum_fare FROM rides WHERE id=${id}::bigint`;
 if(!ride||String(ride.driver_id)!==String(driver.id)||ride.status!=="on trip")return c.json({error:"Only your active ride can request a destination change."},409);
 const origin={lat:driver.lat,lng:driver.lng};
 const [destination]=await sql`SELECT id,lat,lng FROM locations WHERE id=${dropId}::bigint`;
 const rate={baseFare:Number(ride.base_fare),perKm:Number(ride.per_km_rate),minimumFare:Number(ride.minimum_fare)};
 if(!origin||!destination||origin.lat==null||origin.lng==null||destination.lat==null||destination.lng==null||!Number.isFinite(rate.perKm))return c.json({error:"Route coordinates or vehicle rate unavailable."},400);
 let km=0;try{const route=await fetch("https://router.project-osrm.org/route/v1/driving/"+Number(origin.lng)+","+Number(origin.lat)+";"+Number(destination.lng)+","+Number(destination.lat)+"?overview=false");if(route.ok){const data:any=await route.json();if(data.code==="Ok"&&data.routes?.[0]?.distance>0)km=Math.round(data.routes[0].distance/100)/10;}}catch{}
 if(!(km>0))return c.json({error:"New route distance is temporarily unavailable. Please try again."},503);
 const fare=Math.max(Number(rate.minimumFare),Math.round((Number(rate.baseFare)+km*Number(rate.perKm))/5)*5);
 const [row]=await sql`UPDATE rides SET pending_dropoff_location_id=${dropId}::bigint,pending_estimated_distance_km=${km},pending_fare=${fare},destination_change_status='proposed' WHERE id=${id}::bigint AND driver_id=${String(driver.id)}::bigint AND status='on trip' RETURNING id::text AS id,pending_dropoff_location_id::text AS "pendingDropoffLocationId",pending_estimated_distance_km AS "pendingEstimatedDistanceKm",pending_fare AS "pendingFare",destination_change_status AS "destinationChangeStatus"`;
 return row?c.json(row):c.json({error:"Could not submit destination change."},409);
});
app.post("/app-api/rides/:id/destination-decision",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const b=await c.req.json(),sql=neon(c.env.DATABASE_URL),id=c.req.param("id"),approve=b.approve===true;
 const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id}`;if(!person)return c.json({error:"Passenger profile not found."},403);
 const [row]=await sql`UPDATE rides SET dropoff_location_id=CASE WHEN ${approve} THEN pending_dropoff_location_id ELSE dropoff_location_id END,estimated_distance_km=CASE WHEN ${approve} THEN pending_estimated_distance_km ELSE estimated_distance_km END,fare=CASE WHEN ${approve} THEN pending_fare ELSE fare END,pending_dropoff_location_id=NULL,pending_estimated_distance_km=NULL,pending_fare=NULL,destination_change_status=CASE WHEN ${approve} THEN 'approved' ELSE 'rejected' END WHERE id=${id}::bigint AND passenger_id=${String(person.id)}::bigint AND status='on trip' AND destination_change_status='proposed' RETURNING id::text AS id,dropoff_location_id::text AS "dropoffLocationId",estimated_distance_km AS "estimatedDistanceKm",fare,destination_change_status AS "destinationChangeStatus"`;
 return row?c.json(row):c.json({error:"No pending destination change found for this ride."},409);
});
app.post("/app-api/rides/:id/fare-received",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL),id=c.req.param("id");
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;if(!driver)return c.json({error:"Approved driver profile not found."},403);
 const [row]=await sql`UPDATE rides SET payment_status='received' WHERE id=${id}::bigint AND driver_id=${String(driver.id)}::bigint AND status='completed' AND payment_status='pending' RETURNING id::text AS id,payment_status AS "paymentStatus",fare,commission_percent_snapshot AS "commissionPercentSnapshot"`;
 if(!row)return c.json({error:"Payment is not pending for this ride."},409);
 const [commissionPolicy]=await sql`SELECT commission_percent_override AS "commissionPercentOverride" FROM drivers WHERE id=${String(driver.id)}::bigint`;
 const effectivePercent=commissionPolicy?.commissionPercentOverride==null?Number(row.commissionPercentSnapshot??0):Number(commissionPolicy.commissionPercentOverride);
 const commission=Math.round((Number(row.fare)*effectivePercent/100)*100)/100;
 if(commission>0){
  const [ledger]=await sql`INSERT INTO driver_wallet_transactions(driver_id,type,amount,status,method,ride_id,note) VALUES(${driver.id},'commission',${commission},'completed','Wallet',${id}::bigint,'Commission ${effectivePercent}% on paid ride #${id}') ON CONFLICT DO NOTHING RETURNING id`;
  if(ledger){
   await sql`INSERT INTO driver_wallets(driver_id) VALUES(${driver.id}) ON CONFLICT(driver_id) DO NOTHING`;
   await sql`UPDATE driver_wallets SET commission_due=commission_due+GREATEST(0,${commission}-balance),balance=GREATEST(0,balance-${commission}),updated_at=NOW() WHERE driver_id=${driver.id}`;
  }
 }
 return c.json({...row,commissionPercentApplied:effectivePercent,commissionCharged:commission,commissionDue:commission>0});
});
app.post("/app-api/rides/:id/payment-issue",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json(),reason=String(b.reason??"").trim();if(!reason)return c.json({error:"A payment issue reason is required."},400);
 const sql=neon(c.env.DATABASE_URL),id=c.req.param("id");
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;if(!driver)return c.json({error:"Approved driver profile not found."},403);
 const [row]=await sql`UPDATE rides SET payment_status='disputed',payment_issue_reason=${reason} WHERE id=${id}::bigint AND driver_id=${String(driver.id)}::bigint AND status='completed' AND payment_status='pending' RETURNING id::text AS id,payment_status AS "paymentStatus"`;
 return row?c.json(row):c.json({error:"Payment issue cannot be opened for this ride."},409);
});
app.post("/app-api/feedback",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const b=await c.req.json(),role=String(b.role??""),category=String(b.category??""),message=String(b.message??"").trim(),rideId=b.rideId?String(b.rideId):null;
 if(!["driver","passenger"].includes(role)||!["driver_complaint","app_suggestion","passenger_feedback"].includes(category)||!message||message.length>2000)return c.json({error:"Please choose a feedback type and enter a message (up to 2000 characters)."},400);
 if(role==="driver"&&category==="passenger_feedback"||role==="passenger"&&category==="driver_complaint")return c.json({error:"Feedback type does not match your role."},400);
 const sql=neon(c.env.DATABASE_URL);
 if(rideId){const [ride]=await sql`SELECT id FROM rides WHERE id=${rideId}::bigint AND ((passenger_id=(SELECT id FROM passenger_profiles WHERE user_id=${user.id})) OR (driver_id=(SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' ORDER BY d.id DESC LIMIT 1)))`;if(!ride)return c.json({error:"Ride not found for this account."},403);}
 const [row]=await sql`INSERT INTO app_feedback(user_id,role,category,message,ride_id) VALUES(${user.id},${role},${category},${message},${rideId}::bigint) RETURNING id::text AS id,created_at AS "createdAt"`;
 return c.json({ok:true,...row},201);
});
app.get("/app-api/admin/feedback",async(c)=>{
 if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);
 const sql=neon(c.env.DATABASE_URL);
 return c.json(await sql`SELECT id::text AS id,role,category,message,ride_id::text AS "rideId",created_at AS "createdAt" FROM app_feedback ORDER BY created_at DESC LIMIT 200`);
});
app.get("/app-api/admin/payment-issues",async(c)=>{
 const user=auth(c).user();if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);const sql=neon(c.env.DATABASE_URL);await ensureRideLocationNameSchema(sql);
 return c.json(await sql`SELECT r.id::text AS id,r.rider_name AS "riderName",COALESCE(r.pickup_location_name,(SELECT name FROM locations WHERE id=r.pickup_location_id)) AS "pickupLocationName",COALESCE(r.dropoff_location_name,(SELECT name FROM locations WHERE id=r.dropoff_location_id)) AS "dropoffLocationName",r.fare,r.actual_distance_km AS "actualDistanceKm",r.estimated_distance_km AS "estimatedDistanceKm",r.base_fare AS "baseFare",r.per_km_rate AS "perKmRate",r.minimum_fare AS "minimumFare",r.payment_issue_reason AS "paymentIssueReason",r.driver_message AS "driverMessage",r.admin_adjustment_reason AS "adminAdjustmentReason",r.payment_status AS "paymentStatus",d.name AS "driverName",d.phone AS "driverPhone" FROM rides r LEFT JOIN drivers d ON d.id=r.driver_id WHERE r.payment_status IN ('disputed','pending') AND r.status='completed' ORDER BY r.id DESC`);
});
app.patch("/app-api/admin/rides/:id/adjust",async(c)=>{
 const user=auth(c).user();if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);const b=await c.req.json(),reason=String(b.reason??"").trim(),distance=Number(b.distanceKm),fare=Number(b.fare);
 if(!reason)return c.json({error:"An adjustment reason is required."},400);
 if((b.distanceKm!==undefined&&(!Number.isFinite(distance)||distance<=0||distance>1000))||(b.fare!==undefined&&(!Number.isInteger(fare)||fare<=0||fare>1000000)))return c.json({error:"Enter a valid distance and fare."},400);
 const sql=neon(c.env.DATABASE_URL),id=c.req.param("id");
 const [row]=await sql`UPDATE rides SET admin_original_distance_km=COALESCE(admin_original_distance_km,actual_distance_km),admin_original_fare=COALESCE(admin_original_fare,fare),actual_distance_km=COALESCE(${b.distanceKm===undefined?null:distance},actual_distance_km),fare=COALESCE(${b.fare===undefined?null:fare},fare),admin_adjustment_reason=${reason},admin_adjusted_by=${user.email},admin_adjusted_at=NOW(),payment_status=CASE WHEN payment_status='disputed' THEN 'pending' ELSE payment_status END WHERE id=${id}::bigint AND status='completed' AND payment_status IN ('pending','disputed') RETURNING id::text AS id,actual_distance_km AS "actualDistanceKm",fare,admin_adjustment_reason AS "adminAdjustmentReason"`;
 return row?c.json(row):c.json({error:"This ride is not awaiting payment review."},409);
});
app.post("/app-api/feedback",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json(),category=String(b.category??"").trim(),message=String(b.message??"").trim().slice(0,2000);if(!["Ride complaint","Driver complaint","App suggestion","App problem","Other"].includes(category)||message.length<5)return c.json({error:"Choose a category and write at least 5 characters."},400);const sql=neon(c.env.DATABASE_URL);const [d]=await sql`SELECT id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' LIMIT 1`;const [p]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id} LIMIT 1`;const role=d?"Driver":p?"Passenger":"User";const rideId=b.rideId&&/^\\d+$/.test(String(b.rideId))?String(b.rideId):null;const [row]=await sql`INSERT INTO app_feedback(user_id,role,category,ride_id,message) VALUES(${String(user.id)},${role},${category},${rideId},${message}) RETURNING id::text AS id,created_at AS "createdAt"`;return c.json({ok:true,...row},201);});
app.get("/app-api/admin/feedback",async(c)=>{if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);const sql=neon(c.env.DATABASE_URL);return c.json(await sql`SELECT id::text AS id,role,category,ride_id::text AS "rideId",message,status,created_at AS "createdAt" FROM app_feedback ORDER BY created_at DESC LIMIT 200`);});
app.patch("/app-api/rides/:id", async (c) => {
 const b=await c.req.json(),sql=neon(c.env.DATABASE_URL),id=c.req.param("id"),user=auth(c).user();
 if(Object.keys(b).length===1&&"passengerComing" in b){if(!user)return c.json({error:"Sign in required"},401);const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id}`;if(!person)return c.json({error:"Passenger profile not found."},403);const [row]=await sql`UPDATE rides SET passenger_coming_at=NOW() WHERE id=${id}::bigint AND passenger_id=${person.id} AND status='driver assigned' AND driver_arrived_at IS NOT NULL RETURNING id::text AS id,passenger_coming_at AS "passengerComingAt"`;return row?c.json(row):c.json({error:"Driver has not arrived yet."},409);}
 if("passengerRating" in b){const rating=Number(b.passengerRating),experience=String(b.passengerExperience??"").trim(),feedback=String(b.passengerFeedback??"").trim();if(!Number.isInteger(rating)||rating<1||rating>5)return c.json({error:"Rating must be 1–5"},400);if(experience&& !["Good experience","Average experience","Bad experience"].includes(experience))return c.json({error:"Choose a valid experience option."},400);if(feedback.length>1000)return c.json({error:"Feedback must be 1000 characters or less."},400);if(!user)return c.json({error:"Sign in required"},401);const [row]=await sql`UPDATE rides SET passenger_rating=${rating},passenger_experience=${experience||null},passenger_feedback=${feedback||null} WHERE id=${id}::bigint AND passenger_id=(SELECT id FROM passenger_profiles WHERE user_id=${user.id}) AND status='completed' AND payment_status='received' AND passenger_rating IS NULL RETURNING id::text AS id,passenger_rating AS "passengerRating",passenger_experience AS "passengerExperience",passenger_feedback AS "passengerFeedback",driver_id AS "driverId"`;if(!row)return c.json({error:"Ride already rated, not completed, or not yours."},409);await sql`UPDATE drivers SET rating=(SELECT AVG(passenger_rating) FROM rides WHERE driver_id=${row.driverId} AND passenger_rating IS NOT NULL) WHERE id=${row.driverId}`;return c.json(row);}
 if(Object.keys(b).length===1&&"fare" in b){
  if(!user)return c.json({error:"Sign in required"},401);
  const fare=Number(b.fare);if(!Number.isInteger(fare)||fare<1||fare>1000000)return c.json({error:"Enter a valid fare."},400);
  const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id}`;
  const [ride]=await sql`SELECT car_type AS "carType",status,passenger_id AS "passengerId",estimated_distance_km AS km,base_fare AS "baseFare",per_km_rate AS "perKm",fare AS "currentFare" FROM rides WHERE id=${id}::bigint`;
  if(!person||!ride||String(person.id)!==String(ride.passengerId))return c.json({error:"This ride does not belong to your account."},403);

  if(ride.status!=="open")return c.json({error:"Only an open ride can be changed."},409);
  const floor:Record<string,number>={Bike:80,Rickshaw:120,Mini:180,AC:280,Premium:400};
  const minOffer=Math.max(floor[ride.carType]??0,Math.ceil((Number(ride.currentFare)*.8)/5)*5);
  if(fare%5!==0||fare<minOffer)return c.json({error:`Kiraya kam az kam Rs. ${minOffer} hona chahiye.`},400);
  const [row]=await sql`UPDATE rides SET fare=${fare},requested_fare=${fare} WHERE id=${id}::bigint AND passenger_id=${String(person.id)}::bigint AND status='open' AND driver_id IS NULL RETURNING id::text AS id,fare,requested_fare AS "requestedFare"`;
  if(!row)return c.json({error:"Ride is no longer open."},409);
  return c.json(row);
 }
 if("driverRating" in b){
  const rating=Number(b.driverRating),experience=String(b.driverExperience??"").trim(),feedback=String(b.driverFeedback??"").trim();
  if(!Number.isInteger(rating)||rating<1||rating>5)return c.json({error:"Rating must be 1–5"},400);
  if(experience&&!["Good experience","Average experience","Bad experience"].includes(experience))return c.json({error:"Choose a valid experience option."},400);
  if(feedback.length>1000)return c.json({error:"Feedback must be 1000 characters or less."},400);
  if(!user)return c.json({error:"Sign in required"},401);
  const [row]=await sql`UPDATE rides SET driver_rating=${rating},driver_experience=${experience||null},driver_feedback=${feedback||null} WHERE id=${id}::bigint AND driver_id=(SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' ORDER BY d.id DESC LIMIT 1) AND status='completed' AND payment_status='received' AND driver_rating IS NULL RETURNING id::text AS id,driver_rating AS "driverRating",driver_experience AS "driverExperience",driver_feedback AS "driverFeedback",passenger_id AS "passengerId"`;
  if(!row)return c.json({error:"Ride already rated, not completed, or not yours."},409);
  await sql`UPDATE passenger_profiles SET rating=(SELECT AVG(driver_rating) FROM rides WHERE passenger_id=${row.passengerId} AND driver_rating IS NOT NULL) WHERE id=${row.passengerId}`;
  return c.json(row);
 }
 if(!user)return c.json({error:"Sign in required"},401);
 if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);
 const allowed=["driverId","riderName","pickupLocationId","dropoffLocationId","pickupTime","carType","fare","status","passengerRating","driverRating","paymentMethod"];
 const cols:Record<string,string>={driverId:"driver_id",riderName:"rider_name",pickupLocationId:"pickup_location_id",dropoffLocationId:"dropoff_location_id",pickupTime:"pickup_time",carType:"car_type",fare:"fare",status:"status",passengerRating:"passenger_rating",driverRating:"driver_rating",paymentMethod:"payment_method"};
 const sets=Object.keys(b).filter(k=>allowed.includes(k)).map(k=>cols[k]);
 if(!sets.length)return c.json({error:"No allowed fields supplied."},400);
 const [row]=await sql`UPDATE rides SET ${sql(cols[sets[0]]+" = "+(b[Object.keys(b).filter(k=>allowed.includes(k))[0]]??null))} WHERE id=${id}::bigint RETURNING id::text AS id,status`;
 return row?c.json(row):c.json({error:"Ride not found."},404);
});
app.delete("/app-api/rides/:id", async (c) => {
 const user=auth(c).user();if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);
 const sql=neon(c.env.DATABASE_URL);
 await sql`DELETE FROM "rides" WHERE "id" = ${c.req.param("id")}::bigint`;
 return c.body(null, 204);
});
app.get("/app-api/ride-reviews",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const sql=neon(c.env.DATABASE_URL);
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!driver)return c.json([]);
 return c.json(await sql`SELECT id::text AS id,passenger_rating AS rating,passenger_experience AS experience,passenger_feedback AS feedback,completed_at AS "completedAt" FROM rides WHERE driver_id=${String(driver.id)}::bigint AND passenger_rating IS NOT NULL ORDER BY completed_at DESC LIMIT 100`);
});
app.get("/app-api/passenger-reviews",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const sql=neon(c.env.DATABASE_URL);
 const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id}`;
 if(!person)return c.json([]);
 return c.json(await sql`SELECT id::text AS id,driver_rating AS rating,driver_experience AS experience,driver_feedback AS feedback,completed_at AS "completedAt" FROM rides WHERE passenger_id=${String(person.id)}::bigint AND driver_rating IS NOT NULL ORDER BY completed_at DESC LIMIT 100`);
});
app.get("/app-api/driver-wallet",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const sql=neon(c.env.DATABASE_URL);
 const [driver]=await sql`SELECT d.id,d.easypaisa_number AS "easypaisaNumber",d.jazzcash_number AS "jazzCashNumber",d.easypaisa_enabled AS "easypaisaEnabled",d.jazzcash_enabled AS "jazzcashEnabled" FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!driver)return c.json({balance:0,commissionDue:0,transactions:[]});
 const [wallet]=await sql`SELECT balance,commission_due AS "commissionDue" FROM driver_wallets WHERE driver_id=${String(driver.id)}::bigint`;
 const transactions=await sql`SELECT id::text AS id,type,amount,status,method,reference,note,created_at AS "createdAt" FROM driver_wallet_transactions WHERE driver_id=${String(driver.id)}::bigint ORDER BY created_at DESC LIMIT 100`;
 const [held]=await sql`SELECT COALESCE(SUM(amount),0) AS amount FROM driver_wallet_transactions WHERE driver_id=${String(driver.id)}::bigint AND status='on_hold'`;return c.json({balance:Number(wallet?.balance??0),commissionDue:Number(wallet?.commissionDue??0),onHold:Number(held?.amount??0),easypaisaNumber:driver.easypaisaNumber??"",jazzCashNumber:driver.jazzCashNumber??"",easypaisaEnabled:driver.easypaisaEnabled===true,jazzcashEnabled:driver.jazzcashEnabled===true,transactions});
});
app.get("/app-api/admin/driver-wallets",async(c)=>{
 const user=auth(c).user();if(!(await isAdminUser(c)))return c.json({error:"Admin access only"},403);
 const sql=neon(c.env.DATABASE_URL);
 return c.json(await sql`SELECT d.id::text AS "driverId",d.name,d.phone,COALESCE(w.balance,0) AS balance,COALESCE(w.commission_due,0) AS "commissionDue",COALESCE((SELECT SUM(amount) FROM driver_wallet_transactions WHERE driver_id=d.id AND type='deposit' AND status='completed'),0) AS "totalDeposits",COALESCE((SELECT SUM(amount) FROM driver_wallet_transactions WHERE driver_id=d.id AND type='withdrawal' AND status='completed'),0) AS "totalWithdrawals" FROM drivers d LEFT JOIN driver_wallets w ON w.driver_id=d.id ORDER BY d.name`);
});
app.post("/app-api/driver-wallet/deposit",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const b=await c.req.json(),amount=Number(b.amount),method=String(b.method??"").trim(),reference=String(b.reference??"").trim();
 if(!Number.isFinite(amount)||amount<=0||amount>1000000||!["JazzCash","Easypaisa","Cash"].includes(method)||!reference||reference.length>120)return c.json({error:"Enter a valid amount, payment method and reference."},400);
 const sql=neon(c.env.DATABASE_URL);
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!driver)return c.json({error:"Approved driver profile required."},403);
 const [row]=await sql`INSERT INTO driver_wallet_transactions(driver_id,type,amount,status,method,reference,note) VALUES(${driver.id},'deposit',${amount},'pending',${method},${reference},'Driver submitted a deposit request') RETURNING id::text AS id,type,amount,status,method,reference,note,created_at AS "createdAt"`;
 return c.json(row,201);
});
app.post("/app-api/driver-wallet/withdraw",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const b=await c.req.json(),amount=Number(b.amount),method=String(b.method??"").trim(),account=String(b.account??"").trim();
 if(!Number.isFinite(amount)||amount<=0||amount>1000000||!["JazzCash","Easypaisa","Bank Transfer"].includes(method)||!account||account.length>120)return c.json({error:"Enter a valid amount, payment method and account."},400);
 const sql=neon(c.env.DATABASE_URL);
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!driver)return c.json({error:"Approved driver profile required."},403);
 const [wallet]=await sql`SELECT balance,commission_due AS "commissionDue" FROM driver_wallets WHERE driver_id=${String(driver.id)}::bigint`;
 if(Number(wallet?.balance??0)<amount)return c.json({error:"Insufficient wallet balance."},409);
 const [row]=await sql`INSERT INTO driver_wallet_transactions(driver_id,type,amount,status,method,reference,note) VALUES(${driver.id},'withdrawal',${amount},'pending',${method},${account},'Driver submitted a withdrawal request') RETURNING id::text AS id,type,amount,status,method,reference,note,created_at AS "createdAt"`;
 return c.json(row,201);
});

app.get("/app-api/admin-console/status",async(c)=>{
 const allowed=await isAdminUser(c);if(!allowed)return c.json({isAdmin:false,configured:false,phone:null});
 const sql=neon(c.env.DATABASE_URL),[profile]=await sql`SELECT mobile FROM passenger_profiles WHERE user_id=${auth(c).user().id} LIMIT 1`,[credential]=await sql`SELECT 1 FROM admin_console_credentials WHERE id=1`;
 return c.json({isAdmin:true,configured:!!credential,phone:profile?.mobile??null});
});
app.post("/app-api/admin-console/setup",async(c)=>{
 if(!(await isAdminUser(c)))return c.json({error:"Admin identity verification failed."},403);
 try {
  const b=await c.req.json(),mobile=String(b.mobile??"").replace(/[^0-9]/g,""),pin=String(b.pin??""),confirm=String(b.confirmPin??"");
  if(!/^\d{6}$/.test(pin)||pin!==confirm)return c.json({error:"PIN must be six digits and both entries must match."},400);
  const sql=neon(c.env.DATABASE_URL),user=auth(c).user();
  const [profile]=await sql`SELECT mobile FROM passenger_profiles WHERE user_id=${user.id} LIMIT 1`;
  if(!profile||String(profile.mobile??"").replace(/[^0-9]/g,"")!==mobile)return c.json({error:"Mobile number does not match your verified profile."},403);
  const salt=hex(crypto.getRandomValues(new Uint8Array(16))),digest=await hashAdminPin(pin,salt);
  await sql`INSERT INTO admin_console_credentials(id,mobile,pin_salt,pin_hash,updated_at) VALUES(1,${profile.mobile},${salt},${digest},NOW()) ON CONFLICT(id) DO UPDATE SET mobile=EXCLUDED.mobile,pin_salt=EXCLUDED.pin_salt,pin_hash=EXCLUDED.pin_hash,updated_at=NOW()`;
  return c.json({ok:true});
 } catch(error) {
  const failure = error && typeof error === "object" ? error as { name?: unknown; code?: unknown; cause?: { code?: unknown } } : {};
  const diagnosticName = typeof failure.name === "string" ? failure.name : "UnknownError";
  const rawCode = typeof failure.code === "string" ? failure.code : typeof failure.cause?.code === "string" ? failure.cause.code : "unknown";
  const diagnosticCode = /^[A-Za-z0-9_-]{1,32}$/.test(rawCode) ? rawCode : "unknown";
  console.error("[admin-pin] setup failed", { name: diagnosticName, code: diagnosticCode });
  return c.json({error:"PIN save failed on the Development database. Please retry.", diagnostic:diagnosticName + "/" + diagnosticCode},500);
 }
});
app.post("/app-api/admin-console/check",async(c)=>{if(!(await isAdminUser(c)))return c.json({error:"Verified Admin email sign-in required."},403);const b=await c.req.json(),mobile=String(b.mobile??"").replace(/[^0-9]/g,""),pin=String(b.pin??"");const sql=neon(c.env.DATABASE_URL),[profile]=await sql`SELECT mobile FROM passenger_profiles WHERE user_id=${auth(c).user().id} LIMIT 1`;if(!profile||String(profile.mobile??"").replace(/[^0-9]/g,"")!==mobile||!(await isAdminConsole(c,pin)))return c.json({error:"Mobile number or PIN is incorrect."},403);return c.json({ok:true});});
app.post("/app-api/admin-console/reset",async(c)=>{if(!(await isAdminUser(c)))return c.json({error:"PIN reset کے لیے تصدیق شدہ Admin email سے سائن اِن کریں۔"},403);const b=await c.req.json(),mobile=String(b.mobile??"").replace(/[^0-9]/g,""),pin=String(b.pin??""),confirm=String(b.confirmPin??"");if(!/^\d{6}$/.test(pin)||pin!==confirm)return c.json({error:"نیا PIN چھ ہندسوں کا ہو اور دونوں خانے ایک جیسے ہوں۔"},400);const sql=neon(c.env.DATABASE_URL),[profile]=await sql`SELECT mobile FROM passenger_profiles WHERE user_id=${auth(c).user().id} LIMIT 1`,[credential]=await sql`SELECT mobile FROM admin_console_credentials WHERE id=1`;if(!profile||String(profile.mobile??"").replace(/[^0-9]/g,"")!==mobile||!credential||String(credential.mobile??"").replace(/[^0-9]/g,"")!==mobile)return c.json({error:"رجسٹرڈ موبائل نمبر میچ نہیں ہوا۔"},403);const salt=hex(crypto.getRandomValues(new Uint8Array(16))),digest=await hashAdminPin(pin,salt);await sql`UPDATE admin_console_credentials SET pin_salt=${salt},pin_hash=${digest},updated_at=NOW() WHERE id=1`;return c.json({ok:true});});
app.get("/app-api/admin-console/audit",async(c)=>{if(!(await isAdminConsole(c)))return c.json({error:"Admin access only."},403);const sql=neon(c.env.DATABASE_URL);return c.json(await sql`SELECT a.id::text AS id,a.application_id::text AS "applicationId",a.driver_id::text AS "driverId",a.decision,a.reason,a.decided_at AS "decidedAt",da.name AS "applicantName",d.name AS "driverName" FROM admin_decision_audit a LEFT JOIN driver_applications da ON da.id=a.application_id LEFT JOIN drivers d ON d.id=a.driver_id ORDER BY a.decided_at DESC LIMIT 100`);});
app.get("/app-api/admin/me",async(c)=>c.json({isAdmin:await isAdminUser(c)}));
app.get("/app-api/admin/drivers",async(c)=>{
 if(!(await isAdminConsole(c)))return c.json({error:"Admin access only. Enter your Admin PIN."},403);
 const sql=neon(c.env.DATABASE_URL);
 return c.json(await sql`SELECT id::text AS id,name,phone,car_type AS "carType",car_model AS "carModel",car_number AS "carNumber",approval_status AS "approvalStatus",availability,commission_percent_override AS "commissionPercentOverride" FROM drivers ORDER BY CASE WHEN approval_status='approved' THEN 0 ELSE 1 END,id DESC`);
});
app.patch("/app-api/admin/drivers/:id/status",async(c)=>{
 if(!(await isAdminConsole(c)))return c.json({error:"Admin access only. Enter your Admin PIN."},403);
 const b=await c.req.json();
 if(!["approved","suspended"].includes(b.approvalStatus))return c.json({error:"Invalid driver status"},400);
 const sql=neon(c.env.DATABASE_URL);
 const [row]=await sql`UPDATE drivers SET approval_status=${b.approvalStatus},availability='offline' WHERE id=${c.req.param("id")}::bigint RETURNING id::text AS id,approval_status AS "approvalStatus",availability`;
 if(row)await sql`INSERT INTO admin_decision_audit(driver_id,decision,reason,decided_by) VALUES(${c.req.param("id")}::bigint,${b.approvalStatus},NULL,${auth(c).user().id})`;
 return row?c.json(row):c.json({error:"Driver not found"},404);
});
async function licenseExpiryIsValid(sql:any,value:any){if(typeof value!=="string"||! /^\d{4}-\d{2}-\d{2}$/.test(value))return false;try{const [row]=await sql`SELECT ${value}::date >= (NOW() AT TIME ZONE 'Asia/Karachi')::date AS valid`;return row?.valid===true;}catch{return false;}}
app.post("/app-api/driver-applications", async (c) => {
 const b=await c.req.json(),sql=neon(c.env.DATABASE_URL),user=auth(c).user();
 if(!user)return c.json({error:"Sign in required"},401);
 const required=[b.name,b.phone,b.city,b.profilePhotoKey,b.cnicNumber,b.cnicFrontKey,b.cnicBackKey,b.licenseNumber,b.licenseExpiry,b.licenseFrontKey,b.licenseBackKey,b.carType,b.vehicleBrand,b.carModel,b.modelYear,b.vehicleColor,b.carNumber,b.vehiclePhotoKeys?.[0],b.vehiclePhotoKeys?.[1],b.vehiclePhotoKeys?.[2]];
 if(required.some(v=>v===undefined||v===null||String(v).trim()===""))return c.json({error:"Please complete all four registration pages and all required photos."},400);
 if(!await licenseExpiryIsValid(sql,b.licenseExpiry))return c.json({error:"Driving licence has expired or its expiry date is invalid. Please renew it and enter a valid future date."},400);
 const [row]=await sql`INSERT INTO driver_applications (applicant_user_id,name,phone,city,date_of_birth,gender,profile_photo_key,cnic_number,cnic_front_key,cnic_back_key,license_number,license_key,license_back_key,license_expiry,car_type,vehicle_brand,car_model,model_year,vehicle_color,car_number,vehicle_photo_keys,vehicle_document_key,jazzcash_number,easypaisa_number,status) VALUES (${user.id},${b.name},${b.phone},${b.city},${b.dateOfBirth??null},${b.gender??null},${b.profilePhotoKey},${b.cnicNumber},${b.cnicFrontKey},${b.cnicBackKey??null},${b.licenseNumber??null},${b.licenseFrontKey??null},${b.licenseBackKey??null},${b.licenseExpiry??null},${b.carType},${b.vehicleBrand||null},${b.carModel},${b.modelYear??null},${b.vehicleColor},${b.carNumber},${b.vehiclePhotoKeys},${b.vehicleDocumentKey??null},${b.jazzCashNumber||null},${b.easypaisaNumber||null},'pending') RETURNING id::text AS id,status`;
 await sql`INSERT INTO passenger_profiles(user_id,name,mobile,photo) VALUES(${user.id},${b.name},${b.phone},${b.profilePhotoKey}) ON CONFLICT(user_id) WHERE user_id IS NOT NULL DO UPDATE SET name=EXCLUDED.name,mobile=EXCLUDED.mobile,photo=EXCLUDED.photo`;
 if(!row)return c.json({error:"Driver profile was not found or could not be updated."},404);
 return c.json(row);
});
app.get("/app-api/my-driver-application", async (c) => {
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const sql=neon(c.env.DATABASE_URL);
 const [row]=await sql`SELECT da.id::text AS id,da.status,da.rejection_reason AS "rejectionReason",da.name,da.phone,da.city,da.date_of_birth AS "dateOfBirth",da.gender,da.profile_photo_key AS "profilePhotoKey",da.cnic_number AS "cnicNumber",da.cnic_front_key AS "cnicFrontKey",da.cnic_back_key AS "cnicBackKey",da.license_number AS "licenseNumber",da.license_key AS "licenseFrontKey",da.license_back_key AS "licenseBackKey",da.license_expiry AS "licenseExpiry",da.car_type AS "carType",da.vehicle_brand AS "vehicleBrand",da.car_model AS "carModel",da.model_year AS "modelYear",da.vehicle_color AS "vehicleColor",da.car_number AS "carNumber",da.vehicle_photo_keys AS "vehiclePhotoKeys",da.vehicle_document_key AS "vehicleDocumentKey",da.jazzcash_number AS "jazzCashNumber",da.easypaisa_number AS "easypaisaNumber",(SELECT id::text FROM drivers WHERE regexp_replace(phone,'\\D','','g')=regexp_replace(da.phone,'\\D','','g') AND approval_status='approved' ORDER BY id DESC LIMIT 1) AS "driverId" FROM driver_applications da WHERE da.applicant_user_id=${user.id} ORDER BY da.created_at DESC LIMIT 1`;
 return c.json(row??null);
});
app.patch("/app-api/my-driver-application/profile",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json(),city=String(b.city??"").trim();if(!city||city.length>120)return c.json({error:"Enter a valid city name."},400);const sql=neon(c.env.DATABASE_URL);const [row]=await sql`UPDATE driver_applications SET city=${city},updated_at=NOW() WHERE applicant_user_id=${user.id} AND status='approved' RETURNING id::text AS id,city`;if(!row)return c.json({error:"Approved driver application not found."},404);return c.json(row);});
app.patch("/app-api/driver-applications/:id/resubmit", async (c) => {
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const b=await c.req.json(),sql=neon(c.env.DATABASE_URL);
 const required=[b.name,b.phone,b.city,b.profilePhotoKey,b.cnicNumber,b.cnicFrontKey,b.cnicBackKey,b.licenseNumber,b.licenseExpiry,b.licenseFrontKey,b.licenseBackKey,b.carType,b.vehicleBrand,b.carModel,b.modelYear,b.vehicleColor,b.carNumber,b.vehiclePhotoKeys?.[0],b.vehiclePhotoKeys?.[1],b.vehiclePhotoKeys?.[2]];
 if(required.some(v=>v===undefined||v===null||String(v).trim()===""))return c.json({error:"Please complete all four registration pages and all required photos."},400);
 if(!await licenseExpiryIsValid(sql,b.licenseExpiry))return c.json({error:"Driving licence has expired or its expiry date is invalid. Please renew it and enter a valid future date."},400);
 const [row]=await sql`UPDATE driver_applications SET phone=${b.phone},city=${b.city},name=${b.name},date_of_birth=${b.dateOfBirth??null},gender=${b.gender??null},profile_photo_key=${b.profilePhotoKey},cnic_number=${b.cnicNumber},cnic_front_key=${b.cnicFrontKey},cnic_back_key=${b.cnicBackKey??null},license_number=${b.licenseNumber??null},license_key=${b.licenseFrontKey??null},license_back_key=${b.licenseBackKey??null},license_expiry=${b.licenseExpiry??null},car_type=${b.carType},vehicle_brand=${b.vehicleBrand||null},car_model=${b.carModel},model_year=${b.modelYear??null},vehicle_color=${b.vehicleColor},car_number=${b.carNumber},vehicle_photo_keys=${b.vehiclePhotoKeys},vehicle_document_key=${b.vehicleDocumentKey??null},jazzcash_number=${b.jazzCashNumber||null},easypaisa_number=${b.easypaisaNumber||null},status='pending',rejection_reason=NULL,updated_at=NOW() WHERE id=${c.req.param("id")}::bigint AND applicant_user_id=${user.id} AND status='rejected' RETURNING id::text AS id,status`;
 return row?c.json(row):c.json({error:"Rejected application not found."},404);
});
app.get("/app-api/driver-applications", async (c) => {
 const user=auth(c).user(); if(!(await isAdminConsole(c))) return c.json({error:"Admin access only. Enter your Admin PIN."},403);
 const sql=neon(c.env.DATABASE_URL);
 return c.json(await sql`SELECT id::text AS id,name,phone,city,date_of_birth AS "dateOfBirth",gender,profile_photo_key AS "profilePhotoKey",car_type AS "carType",vehicle_brand AS "vehicleBrand",car_model AS "carModel",model_year AS "modelYear",vehicle_color AS "vehicleColor",car_number AS "carNumber",jazzcash_number AS "jazzCashNumber",easypaisa_number AS "easypaisaNumber",cnic_number AS "cnicNumber",cnic_front_key AS "cnicFrontKey",cnic_back_key AS "cnicBackKey",license_number AS "licenseNumber",license_key AS "licenseFrontKey",license_back_key AS "licenseBackKey",license_expiry AS "licenseExpiry",vehicle_photo_keys AS "vehiclePhotoKeys",vehicle_document_key AS "vehicleDocumentKey",status,rejection_reason AS "rejectionReason",created_at AS "createdAt",updated_at AS "updatedAt" FROM driver_applications ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,created_at DESC`);
});
app.patch("/app-api/driver-applications/:id", async (c) => {
 const user=auth(c).user(); if(!(await isAdminConsole(c))) return c.json({error:"Admin access only. Enter your Admin PIN."},403);
 const b=await c.req.json(); if(!["approved","rejected"].includes(b.status)) return c.json({error:"Invalid decision"},400);
 if(b.status==="rejected"&&!String(b.rejectionReason??"").trim())return c.json({error:"A rejection reason is required."},400);
 const sql=neon(c.env.DATABASE_URL);
 const [a]=await sql`UPDATE driver_applications SET status=${b.status},rejection_reason=${b.status==="rejected"?String(b.rejectionReason).trim():null},updated_at=NOW() WHERE id=${c.req.param("id")}::bigint AND status='pending' RETURNING *`;
 if(!a) return c.json({error:"Application not found"},404);
 await sql`INSERT INTO admin_decision_audit(application_id,decision,reason,decided_by) VALUES(${c.req.param("id")}::bigint,${b.status},${b.status==="rejected"?String(b.rejectionReason).trim():null},${user.id})`;
 if(b.status==="approved") {
  const [d]=await sql`INSERT INTO drivers (name,car_type,car_model,car_number,phone,jazzcash_number,easypaisa_number,rating,availability,approval_status,photo,vehicle_brand,model_year,vehicle_color) VALUES (${a.name},${a.car_type},${a.car_model},${a.car_number},${a.phone},${a.jazzcash_number??null},${a.easypaisa_number??null},5,'offline','approved',${a.profile_photo_key},${a.vehicle_brand},${a.model_year},${a.vehicle_color}) RETURNING id`;
  return c.json({status:"approved",driverId:String(d.id)});
 }
 return c.json({status:"rejected",rejectionReason:a.rejection_reason});
});
app.post("/app-api/files", async (c) => {
 const user=auth(c).user();
 if(!user)return c.json({error:"Sign in required"},401);
 const contentType=(c.req.header("Content-Type")||"").split(";")[0].trim().toLowerCase();
 if(!["image/jpeg","image/png","image/webp"].includes(contentType))return c.json({error:"Please upload a JPG, PNG, or WebP photo."},415);
 const length=Number(c.req.header("Content-Length")||0);
 if(length>10*1024*1024)return c.json({error:"Photo is too large. Maximum size is 10 MB."},413);
 const body=await c.req.arrayBuffer();
 if(!body.byteLength)return c.json({error:"The photo file is empty. Please take the photo again."},400);
 if(body.byteLength>10*1024*1024)return c.json({error:"Photo is too large. Maximum size is 10 MB."},413);
 const key=crypto.randomUUID();
 const sql=neon(c.env.DATABASE_URL);
 await sql`INSERT INTO files(key,owner_id,content_type,data) VALUES(${key},${user.id},${contentType},${new Uint8Array(body)})`;
 return c.json({key},201);
});
app.get("/app-api/files/:key", async (c) => {
 const user=auth(c).user(); if(!user) return c.json({error:"Sign in required"},401);
 const sql=neon(c.env.DATABASE_URL), key=c.req.param("key");
 const adminFileAccess=await isAdminConsole(c);
 const [file]=await sql`SELECT content_type,data FROM files WHERE key=${key} AND (owner_id=${user.id} OR (${adminFileAccess}) OR EXISTS (SELECT 1 FROM drivers d WHERE d.photo=files.key AND d.approval_status='approved'))`;
 if(!file)return c.json({error:"Not found"},404);
 return new Response(file.data,{headers:{"Content-Type":file.content_type,"X-Content-Type-Options":"nosniff","Cache-Control":"private, max-age=300"}});
});
app.get("/app-api/courier-orders",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const sql=neon(c.env.DATABASE_URL);
 await sql`UPDATE courier_orders SET status='expired' WHERE status='open' AND created_at<NOW()-INTERVAL '20 minutes'`;
 const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id} LIMIT 1`;
 const [driver]=await sql`SELECT d.id,d.car_type AS "carType",d.car_model AS "carModel",d.availability,d.lat,d.lng,d.accepts_courier AS "acceptsCourier" FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!person&&!driver)return c.json([]);
 const rows=await sql`SELECT o.id::text AS id,o.passenger_id::text AS "passengerId",o.driver_id::text AS "driverId",o.sender_name AS "senderName",o.sender_phone AS "senderPhone",o.receiver_name AS "receiverName",o.receiver_phone AS "receiverPhone",o.pickup_location_id AS "pickupLocationId",o.dropoff_location_id AS "dropoffLocationId",o.pickup_location_name AS "pickupLocationName",o.dropoff_location_name AS "dropoffLocationName",o.vehicle_type AS "vehicleType",o.parcel_type AS "parcelType",o.weight_kg AS "weightKg",o.parcel_size AS "parcelSize",o.description,o.fare,o.payment_method AS "paymentMethod",o.status,o.created_at AS "createdAt",o.accepted_at AS "acceptedAt",o.picked_up_at AS "pickedUpAt",o.delivered_at AS "deliveredAt",o.delivery_mode AS "deliveryMode",o.pickup_instructions AS "pickupInstructions",o.dropoff_instructions AS "dropoffInstructions",pl.lat AS "pickupLat",pl.lng AS "pickupLng",d.name AS "driverName",d.phone AS "driverPhone",d.lat AS "driverLat",d.lng AS "driverLng",(SELECT COALESCE(json_agg(json_build_object('name',cs.location_name,'stopOrder',cs.stop_order) ORDER BY cs.stop_order),'[]'::json) FROM courier_stops cs WHERE cs.order_id=o.id) AS stops,(SELECT COALESCE(json_agg(json_build_object('id',co.id::text,'driverId',co.driver_id::text,'driverName',od.name,'driverPhone',od.phone,'driverRating',od.rating,'vehicle',od.car_model,'fare',co.offered_fare,'status',co.status) ORDER BY co.offered_fare ASC),'[]'::json) FROM courier_offers co JOIN drivers od ON od.id=co.driver_id WHERE co.order_id=o.id AND co.status IN ('pending','accepted')) AS offers FROM courier_orders o LEFT JOIN locations pl ON pl.id::text=o.pickup_location_id LEFT JOIN drivers d ON d.id=o.driver_id WHERE (${person?.id??null} IS NOT NULL AND o.passenger_id=${person?.id??null}) OR (${driver?.id??null} IS NOT NULL AND o.driver_id=${driver?.id??null}) ORDER BY o.id DESC LIMIT 100`;
 let visible=rows.filter(o=>person&&String(o.passengerId)===String(person.id)||driver&&String(o.driverId)===String(driver.id));
 const [courierService]=await sql`SELECT enabled FROM service_controls WHERE service_key='courier'`;

if(courierService?.enabled!==false&&driver&&driver.acceptsCourier===true&&driver.availability==="available"&&driver.lat!=null&&driver.lng!=null){
  const candidates=await sql`SELECT o.id::text AS id,o.sender_name AS "senderName",o.receiver_name AS "receiverName",o.pickup_location_name AS "pickupLocationName",o.dropoff_location_name AS "dropoffLocationName",o.vehicle_type AS "vehicleType",o.parcel_type AS "parcelType",o.weight_kg AS "weightKg",o.parcel_size AS "parcelSize",o.description,o.fare,o.payment_method AS "paymentMethod",o.status,o.created_at AS "createdAt",o.delivery_mode AS "deliveryMode",o.pickup_instructions AS "pickupInstructions",o.dropoff_instructions AS "dropoffInstructions",(SELECT COALESCE(json_agg(json_build_object('name',cs.location_name,'stopOrder',cs.stop_order) ORDER BY cs.stop_order),'[]'::json) FROM courier_stops cs WHERE cs.order_id=o.id) AS stops,o.pickup_location_id AS "pickupLocationId",o.dropoff_location_id AS "dropoffLocationId",(SELECT lat FROM locations WHERE id::text=o.pickup_location_id) AS "pickupLat",(SELECT lng FROM locations WHERE id::text=o.pickup_location_id) AS "pickupLng" FROM courier_orders o WHERE o.status='open' AND o.created_at>=NOW()-INTERVAL '20 minutes' AND o.driver_id IS NULL ORDER BY o.id DESC`;
  const online=await sql`SELECT d.id,d.car_type AS "carType",d.car_model AS "carModel",d.lat,d.lng FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.status='approved' AND d.approval_status='approved' AND d.availability='available' AND d.accepts_courier=TRUE AND d.lat IS NOT NULL AND d.lng IS NOT NULL`;
  const cls=dispatchClass(driver.carType,driver.carModel),driverIsBike=cls==="Bike";
  for(const order of candidates){const compatible=order.vehicleType==="Bike"?driverIsBike:!driverIsBike;if(!compatible||order.pickupLat==null||order.pickupLng==null)continue;const eligible=online.filter(d=>order.vehicleType==="Bike"?dispatchClass(d.carType,d.carModel)==="Bike":dispatchClass(d.carType,d.carModel)!=="Bike"&&["Mini","AC","Premium"].includes(dispatchClass(d.carType,d.carModel)));const nearest=eligible.reduce((m,d)=>Math.min(m,geoDistanceKm(Number(order.pickupLat),Number(order.pickupLng),Number(d.lat),Number(d.lng))),Infinity),radius=nearest<=3?3:nearest<=5?5:nearest<=7?7:0;if(radius>0&&geoDistanceKm(Number(driver.lat),Number(driver.lng),Number(order.pickupLat),Number(order.pickupLng))<=radius)visible.push({...order,dispatchRadiusKm:radius,isAvailable:true});}
 }
 return c.json(visible);
});
app.post("/app-api/courier-orders",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);
 const b=await c.req.json(),sql=neon(c.env.DATABASE_URL);const [service]=await sql`SELECT enabled FROM service_controls WHERE service_key='courier'`;if(service?.enabled===false)return c.json({error:"Courier service is temporarily paused by Admin."},503);
 const [person]=await sql`SELECT id,name,mobile FROM passenger_profiles WHERE user_id=${user.id} LIMIT 1`;
 if(!person)return c.json({error:"Complete your passenger profile first."},400);
 const senderName=String(b.senderName??person.name).trim(),senderPhone=String(b.senderPhone??person.mobile).trim(),receiverName=String(b.receiverName??"").trim(),receiverPhone=String(b.receiverPhone??"").trim(),vehicleType=String(b.vehicleType??"");
 const parcelType=String(b.parcelType??"").trim(),parcelSize=String(b.parcelSize??"Small"),weightKg=Number(b.weightKg??1),description=String(b.description??"").trim().slice(0,500),paymentMethod=String(b.paymentMethod??"Cash"),deliveryMode=String(b.deliveryMode??"door_to_door"),pickupInstructions=String(b.pickupInstructions??"").trim().slice(0,250),dropoffInstructions=String(b.dropoffInstructions??"").trim().slice(0,250);
 const competitorQuote=b.competitorQuote==null||b.competitorQuote===""?null:Number(b.competitorQuote),prohibitedConfirmed=b.prohibitedItemsConfirmed===true,rawStops=Array.isArray(b.stops)?b.stops:[];
 if(rawStops.length>3||rawStops.some((v:any)=>!v?.locationId))return c.json({error:"Choose all extra stops (maximum 3)."},400);
 if(!senderName||!senderPhone||!receiverName||!receiverPhone||!["Bike","Car"].includes(vehicleType)||!parcelType||!["Small","Medium","Large"].includes(parcelSize)||!Number.isFinite(weightKg)||weightKg<=0||weightKg>(vehicleType==="Bike"?10:20)||!["Cash","JazzCash","Easypaisa"].includes(paymentMethod)||!["door_to_door","meet_at_entrance"].includes(deliveryMode)||!prohibitedConfirmed||(competitorQuote!==null&&(!Number.isFinite(competitorQuote)||competitorQuote<=10)))return c.json({error:"Please complete all sender, receiver and parcel details."},400);
 const [a]=await sql`SELECT lat,lng,name FROM locations WHERE id=${String(b.pickupLocationId??"")}::bigint`,[z]=await sql`SELECT lat,lng,name FROM locations WHERE id=${String(b.dropoffLocationId??"")}::bigint`;
 if(!a||!z||a.lat==null||a.lng==null||z.lat==null||z.lng==null||String(b.pickupLocationId)===String(b.dropoffLocationId))return c.json({error:"Choose valid pickup and delivery locations."},400);
 const stops:any[]=[];for(const st of rawStops){const [loc]=await sql`SELECT id::text AS id,lat,lng,name FROM locations WHERE id=${String(st.locationId)}::bigint`;if(!loc||loc.lat==null||loc.lng==null)return c.json({error:"An extra stop is invalid. Please select it again."},400);if([String(b.pickupLocationId),String(b.dropoffLocationId),...stops.map(v=>String(v.id))].includes(String(loc.id)))return c.json({error:"Pickup, delivery and extra stops must be different."},400);stops.push(loc);}
 const km=Number(b.distanceKm);if(!Number.isFinite(km)||km<=0||km>1000||!(b.routeProvider==="OSRM"||b.routeProvider==="Valhalla"))return c.json({error:"Road route is temporarily unavailable. Please try again."},400);
 const routePoints=[a,...stops,z];let straight=0;for(let i=1;i<routePoints.length;i++)straight+=geoDistanceKm(Number(routePoints[i-1].lat),Number(routePoints[i-1].lng),Number(routePoints[i].lat),Number(routePoints[i].lng));if(km+0.2<straight||km>Math.max(100,straight*8))return c.json({error:"Road route could not be verified."},400);
 const rateType=vehicleType==="Bike"?"Bike":"Mini", [pricing]=await sql`SELECT base_fare AS "baseFare",per_km AS "perKm",minimum_fare AS "minimumFare" FROM ride_pricing WHERE vehicle_type=${rateType}`;
 if(!pricing)return c.json({error:"Courier pricing is not configured yet."},503);
 const surcharge=1.25,sizeExtra=parcelSize==="Medium"?50:parcelSize==="Large"?100:0,weightExtra=Math.max(0,Math.ceil(weightKg-2))*20;
 const floor=(vehicleType==="Bike"?120:250)+sizeExtra+weightExtra,base=Math.max(vehicleType==="Bike"?120:250,Math.round((Number(pricing.baseFare)+km*Number(pricing.perKm))*surcharge/5)*5)+sizeExtra+weightExtra,target=competitorQuote===null?base:Math.floor((competitorQuote-10)/5)*5,fare=Math.max(floor,Math.min(base,target));
 const [row]=await sql`INSERT INTO courier_orders(passenger_id,sender_name,sender_phone,receiver_name,receiver_phone,pickup_location_id,dropoff_location_id,pickup_location_name,dropoff_location_name,vehicle_type,parcel_type,weight_kg,parcel_size,description,fare,payment_method,status,delivery_mode,pickup_instructions,dropoff_instructions) VALUES(${person.id},${senderName},${senderPhone},${receiverName},${receiverPhone},${String(b.pickupLocationId)},${String(b.dropoffLocationId)},${String(b.pickupLocationName??a.name)},${String(b.dropoffLocationName??z.name)},${vehicleType},${parcelType},${weightKg},${parcelSize},${description},${fare},${paymentMethod},'open',${deliveryMode},${pickupInstructions},${dropoffInstructions}) RETURNING id::text AS id,status,fare,created_at AS "createdAt"`;
 for(let i=0;i<stops.length;i++)await sql`INSERT INTO courier_stops(order_id,stop_order,location_id,location_name) VALUES(${row.id}::bigint,${i+1},${String(stops[i].id)},${String(stops[i].name)})`;
 await sql`UPDATE courier_orders SET competitor_quote=${competitorQuote},prohibited_items_confirmed=TRUE WHERE id=${row.id}::bigint`;
 return c.json(row,201);
});
app.post("/app-api/courier-orders/:id/offer",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json(),offer=Number(b.fare),sql=neon(c.env.DATABASE_URL),id=c.req.param("id");const [service]=await sql`SELECT enabled FROM service_controls WHERE service_key='courier'`;if(service?.enabled===false)return c.json({error:"Courier service is temporarily paused by Admin."},503);
 if(!Number.isFinite(offer)||offer<50||offer>100000)return c.json({error:"Enter a valid courier offer."},400);
 const [driver]=await sql`SELECT d.id,d.car_type AS "carType",d.car_model AS "carModel",d.availability,d.lat,d.lng,d.accepts_courier AS "acceptsCourier" FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!driver||driver.acceptsCourier!==true||driver.availability!=="available"||driver.lat==null||driver.lng==null)return c.json({error:"Turn on Courier, Online and GPS before sending an offer."},403);
 const [order]=await sql`SELECT o.id,o.vehicle_type AS "vehicleType",o.status,l.lat AS "pickupLat",l.lng AS "pickupLng" FROM courier_orders o JOIN locations l ON l.id::text=o.pickup_location_id WHERE o.id=${id}::bigint AND o.status='open' AND o.driver_id IS NULL AND o.created_at>=NOW()-INTERVAL '20 minutes'`;
 if(!order)return c.json({error:"This parcel request is no longer available."},409);
 const cls=dispatchClass(driver.carType,driver.carModel),compatible=order.vehicleType==="Bike"?cls==="Bike":["Mini","AC","Premium"].includes(cls);if(!compatible)return c.json({error:"Your vehicle is not compatible with this parcel."},403);
 const online=await sql`SELECT d.id,d.car_type AS "carType",d.car_model AS "carModel",d.lat,d.lng FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.status='approved' AND d.approval_status='approved' AND d.availability='available' AND d.accepts_courier=TRUE AND d.lat IS NOT NULL AND d.lng IS NOT NULL`;
 const eligible=online.filter(d=>order.vehicleType==="Bike"?dispatchClass(d.carType,d.carModel)==="Bike":["Mini","AC","Premium"].includes(dispatchClass(d.carType,d.carModel))),nearest=eligible.reduce((m,d)=>Math.min(m,geoDistanceKm(Number(order.pickupLat),Number(order.pickupLng),Number(d.lat),Number(d.lng))),Infinity),radius=nearest<=3?3:nearest<=5?5:nearest<=7?7:0;
 if(!radius||geoDistanceKm(Number(driver.lat),Number(driver.lng),Number(order.pickupLat),Number(order.pickupLng))>radius)return c.json({error:"This parcel is outside your 3/5/7 km service radius."},403);
 const [busyRide]=await sql`SELECT id FROM rides WHERE driver_id=${String(driver.id)}::bigint AND status IN ('driver assigned','on trip') LIMIT 1`,[busyCourier]=await sql`SELECT id FROM courier_orders WHERE driver_id=${String(driver.id)}::bigint AND status IN ('accepted','picked_up') LIMIT 1`;
 if(busyRide||busyCourier)return c.json({error:"Complete your current job before sending an offer."},409);
 const [row]=await sql`INSERT INTO courier_offers(order_id,driver_id,offered_fare,status,updated_at) VALUES(${id}::bigint,${String(driver.id)}::bigint,${offer},'pending',NOW()) ON CONFLICT(order_id,driver_id) DO UPDATE SET offered_fare=EXCLUDED.offered_fare,status='pending',updated_at=NOW() WHERE courier_offers.status<>'accepted' RETURNING id::text AS id,offered_fare AS fare,status`;
 return row?c.json(row,201):c.json({error:"Your offer could not be updated."},409);
});
app.post("/app-api/courier-orders/:id/choose-offer",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL),id=c.req.param("id"),b=await c.req.json(),offerId=String(b.offerId??"");
 const [service]=await sql`SELECT enabled FROM service_controls WHERE service_key='courier'`;if(service?.enabled===false)return c.json({error:"Courier service is temporarily paused by Admin."},503);
 const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id} LIMIT 1`;if(!person)return c.json({error:"Passenger account required."},403);
 const [offer]=await sql`SELECT co.id,co.driver_id AS "driverId",co.order_id AS "orderId",co.offered_fare AS fare,o.vehicle_type AS "vehicleType",o.status,o.pickup_location_id AS "pickupLocationId",l.lat AS "pickupLat",l.lng AS "pickupLng" FROM courier_offers co JOIN courier_orders o ON o.id=co.order_id JOIN locations l ON l.id::text=o.pickup_location_id WHERE co.id=${offerId}::bigint AND o.id=${id}::bigint AND o.passenger_id=${String(person.id)}::bigint AND o.status='open' AND o.created_at>=NOW()-INTERVAL '20 minutes' AND co.status='pending'`;
 if(!offer)return c.json({error:"This offer is no longer available."},409);
 const [driverState]=await sql`SELECT availability,accepts_courier AS "acceptsCourier",approval_status AS "approvalStatus",lat,lng,car_type AS "carType",car_model AS "carModel" FROM drivers WHERE id=${String(offer.driverId)}::bigint LIMIT 1`;
 const [busyRide]=await sql`SELECT id FROM rides WHERE driver_id=${String(offer.driverId)}::bigint AND status IN ('driver assigned','on trip') LIMIT 1`,[busyCourier]=await sql`SELECT id FROM courier_orders WHERE driver_id=${String(offer.driverId)}::bigint AND status IN ('accepted','picked_up') LIMIT 1`;
 if(!driverState||driverState.availability!=="available"||driverState.acceptsCourier!==true||driverState.approvalStatus!=="approved"||driverState.lat==null||driverState.lng==null||offer.pickupLat==null||offer.pickupLng==null||busyRide||busyCourier)return c.json({error:"This driver is no longer available. Please choose another offer."},409);const eligibleDrivers=await sql`SELECT d.car_type AS "carType",d.car_model AS "carModel",d.lat,d.lng FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.status='approved' AND d.approval_status='approved' AND d.availability='available' AND d.accepts_courier=TRUE AND d.lat IS NOT NULL AND d.lng IS NOT NULL`;const compatibleDrivers=eligibleDrivers.filter(d=>offer.vehicleType==="Bike"?dispatchClass(d.carType,d.carModel)==="Bike":["Mini","AC","Premium"].includes(dispatchClass(d.carType,d.carModel))),nearest=compatibleDrivers.reduce((m,d)=>Math.min(m,geoDistanceKm(Number(offer.pickupLat),Number(offer.pickupLng),Number(d.lat),Number(d.lng))),Infinity),radius=nearest<=3?3:nearest<=5?5:nearest<=7?7:0;if(!radius||geoDistanceKm(Number(driverState.lat),Number(driverState.lng),Number(offer.pickupLat),Number(offer.pickupLng))>radius)return c.json({error:"This driver is no longer within the parcel pickup radius."},409);
 const [chosen]=await sql`UPDATE courier_orders SET driver_id=${String(offer.driverId)}::bigint,fare=${Number(offer.fare)},status='accepted',accepted_at=NOW() WHERE id=${id}::bigint AND passenger_id=${String(person.id)}::bigint AND status='open' AND driver_id IS NULL RETURNING id::text AS id,status,driver_id::text AS "driverId",fare`;
 if(!chosen)return c.json({error:"Another driver has already been assigned."},409);
 await sql`UPDATE courier_offers SET status=CASE WHEN id=${offerId}::bigint THEN 'accepted' ELSE 'rejected' END,updated_at=NOW() WHERE order_id=${id}::bigint AND status='pending'`;
 return c.json(chosen);
});
app.post("/app-api/courier-orders/:id/accept",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL),id=c.req.param("id");const [service]=await sql`SELECT enabled FROM service_controls WHERE service_key='courier'`;if(service?.enabled===false)return c.json({error:"Courier service is temporarily paused by Admin."},503);
 const [driver]=await sql`SELECT d.id,d.car_type AS "carType",d.car_model AS "carModel",d.availability,d.lat,d.lng,d.accepts_courier AS "acceptsCourier" FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`;
 if(!driver||driver.acceptsCourier!==true||driver.availability!=="available")return c.json({error:"Turn on Courier and set yourself Online to accept parcel jobs."},403);
 const [order]=await sql`SELECT o.id,o.vehicle_type AS "vehicleType",o.status,l.lat AS "pickupLat",l.lng AS "pickupLng" FROM courier_orders o JOIN locations l ON l.id::text=o.pickup_location_id WHERE o.id=${id}::bigint AND o.status='open' AND o.driver_id IS NULL AND o.created_at>=NOW()-INTERVAL '20 minutes'`;
 if(!order)return c.json({error:"This courier request is no longer available."},409);
 const cls=dispatchClass(driver.carType,driver.carModel),compatible=order.vehicleType==="Bike"?cls==="Bike":["Mini","AC","Premium"].includes(cls);if(!compatible)return c.json({error:"Your vehicle is not compatible with this parcel."},403);
 if(driver.lat==null||driver.lng==null||order.pickupLat==null||order.pickupLng==null)return c.json({error:"Turn on GPS to receive nearby courier jobs."},403);
 const online=await sql`SELECT d.id,d.car_type AS "carType",d.car_model AS "carModel",d.lat,d.lng FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.status='approved' AND d.approval_status='approved' AND d.availability='available' AND d.accepts_courier=TRUE AND d.lat IS NOT NULL AND d.lng IS NOT NULL`;
 const eligible=online.filter(d=>order.vehicleType==="Bike"?dispatchClass(d.carType,d.carModel)==="Bike":["Mini","AC","Premium"].includes(dispatchClass(d.carType,d.carModel))),nearest=eligible.reduce((m,d)=>Math.min(m,geoDistanceKm(Number(order.pickupLat),Number(order.pickupLng),Number(d.lat),Number(d.lng))),Infinity),radius=nearest<=3?3:nearest<=5?5:nearest<=7?7:0;
 if(!radius||geoDistanceKm(Number(driver.lat),Number(driver.lng),Number(order.pickupLat),Number(order.pickupLng))>radius)return c.json({error:"This parcel is outside your 3/5/7 km service radius."},403);
 const [busyRide]=await sql`SELECT id FROM rides WHERE driver_id=${String(driver.id)}::bigint AND status IN ('driver assigned','on trip') LIMIT 1`,[busyCourier]=await sql`SELECT id FROM courier_orders WHERE driver_id=${String(driver.id)}::bigint AND status IN ('accepted','picked_up') LIMIT 1`;
 if(busyRide||busyCourier)return c.json({error:"Complete your current job before accepting another request."},409);
 const [row]=await sql`UPDATE courier_orders SET driver_id=${String(driver.id)}::bigint,status='accepted',accepted_at=NOW() WHERE id=${id}::bigint AND status='open' AND driver_id IS NULL RETURNING id::text AS id,status,driver_id::text AS "driverId",accepted_at AS "acceptedAt"`;
 return row?c.json(row):c.json({error:"Another driver has already accepted this parcel."},409);
});
app.patch("/app-api/courier-orders/:id/status",async(c)=>{
 const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json(),next=String(b.status??""),sql=neon(c.env.DATABASE_URL),id=c.req.param("id");
 if(!["picked_up","delivered","cancelled"].includes(next))return c.json({error:"Invalid courier status."},400);
 const [driver]=await sql`SELECT d.id FROM drivers d JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND da.status='approved' AND d.approval_status='approved' ORDER BY d.id DESC LIMIT 1`,[person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id} LIMIT 1`;
 let row:any=null;
 if(driver&&next!=="cancelled"){row=(await sql`UPDATE courier_orders SET status=${next},picked_up_at=CASE WHEN ${next}='picked_up' THEN NOW() ELSE picked_up_at END,delivered_at=CASE WHEN ${next}='delivered' THEN NOW() ELSE delivered_at END WHERE id=${id}::bigint AND driver_id=${String(driver.id)}::bigint AND ((${next}='picked_up' AND status='accepted') OR (${next}='delivered' AND status='picked_up')) RETURNING id::text AS id,status,delivered_at AS "deliveredAt"`)[0]??null;}
 else if(person&&next==="cancelled"){row=(await sql`UPDATE courier_orders SET status='cancelled',cancelled_at=NOW() WHERE id=${id}::bigint AND passenger_id=${String(person.id)}::bigint AND status='open' RETURNING id::text AS id,status`)[0]??null;}
 if(!row)return c.json({error:"This parcel cannot move to that status, or it does not belong to your account."},409);
 return c.json(row);
});


async function cityToCityEnabled(sql:any){const [row]=await sql`SELECT enabled FROM service_controls WHERE service_key='city_to_city'`;return row?.enabled===true;}
app.get("/app-api/services/status",async(c)=>{const sql=neon(c.env.DATABASE_URL);const rows=await sql`SELECT service_key AS key,enabled FROM service_controls`;return c.json(Object.fromEntries(rows.map((r:any)=>[r.key,r.enabled===true])));});
app.get("/app-api/admin/wallet/settings",async(c)=>{if(!(await isAdminConsole(c)))return c.json({error:"Admin access only. Enter your Admin PIN."},403);const sql=neon(c.env.DATABASE_URL);const [row]=await sql`SELECT commission_percent AS "commissionPercent",minimum_wallet_balance AS "minimumWalletBalance" FROM wallet_settings WHERE id=1`;return c.json(row??{commissionPercent:0,minimumWalletBalance:0});});
app.patch("/app-api/admin/wallet/settings",async(c)=>{if(!(await isAdminConsole(c)))return c.json({error:"Admin access only. Enter your Admin PIN."},403);const b=await c.req.json(),percent=Number(b.commissionPercent),floor=Number(b.minimumWalletBalance??0);if(!Number.isFinite(percent)||percent<0||percent>30||!Number.isFinite(floor)||floor<0||floor>100000)return c.json({error:"Commission must be 0–30% and minimum wallet balance must be between Rs. 0 and Rs. 100,000."},400);const sql=neon(c.env.DATABASE_URL);const [row]=await sql`INSERT INTO wallet_settings(id,commission_percent,minimum_wallet_balance) VALUES(1,${percent},${floor}) ON CONFLICT(id) DO UPDATE SET commission_percent=EXCLUDED.commission_percent,minimum_wallet_balance=EXCLUDED.minimum_wallet_balance,updated_at=NOW() RETURNING commission_percent AS "commissionPercent",minimum_wallet_balance AS "minimumWalletBalance"`;return c.json(row);});
app.get("/app-api/admin/services",async(c)=>{if(!(await isAdminConsole(c)))return c.json({error:"Admin access only."},403);const sql=neon(c.env.DATABASE_URL);return c.json(await sql`SELECT service_key AS key,enabled FROM service_controls ORDER BY service_key`);});
app.patch("/app-api/admin/services/:key",async(c)=>{if(!(await isAdminConsole(c)))return c.json({error:"Admin access only."},403);const key=c.req.param("key"),b=await c.req.json();if(!["local_rides","courier","city_to_city","wallet","ride_pin"].includes(key)||typeof b.enabled!=="boolean")return c.json({error:"Invalid service setting."},400);const sql=neon(c.env.DATABASE_URL);const [row]=await sql`INSERT INTO service_controls(service_key,enabled) VALUES(${key},${b.enabled}) ON CONFLICT(service_key) DO UPDATE SET enabled=EXCLUDED.enabled,updated_at=NOW() RETURNING service_key AS key,enabled`;return c.json(row);});
app.get("/app-api/city-to-city/profile",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL);const [row]=await sql`SELECT id::text AS id,name,phone,city,date_of_birth AS "dateOfBirth",cnic_number AS "cnicNumber",cnic_front_key AS "cnicFrontKey",cnic_back_key AS "cnicBackKey",profile_photo_key AS "profilePhotoKey",license_number AS "licenseNumber",license_expiry AS "licenseExpiry",license_front_key AS "licenseFrontKey",license_back_key AS "licenseBackKey",vehicle_brand AS "vehicleBrand",vehicle_model AS "vehicleModel",model_year AS "modelYear",vehicle_color AS "vehicleColor",vehicle_number AS "vehicleNumber",vehicle_photo_keys AS "vehiclePhotoKeys",vehicle_document_key AS "vehicleDocumentKey",status,rejection_reason AS "rejectionReason" FROM city_to_city_driver_profiles WHERE user_id=${user.id} LIMIT 1`;return c.json(row??null);});
app.post("/app-api/city-to-city/profile",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json(),sql=neon(c.env.DATABASE_URL);const required=[b.name,b.phone,b.city,b.dateOfBirth,b.cnicNumber,b.cnicFrontKey,b.cnicBackKey,b.vehicleBrand,b.vehicleModel,b.modelYear,b.vehicleColor,b.vehicleNumber,b.vehiclePhotoKeys?.[0],b.vehicleDocumentKey];if(required.some(v=>v==null||String(v).trim()===""))return c.json({error:"Complete every required verification field."},400);if(!/^\d{4}-\d{2}-\d{2}$/.test(String(b.dateOfBirth))||String(b.dateOfBirth)>new Date().toISOString().slice(0,10)||String(b.cnicNumber).replace(/\D/g,"").length!==13)return c.json({error:"Enter a valid date of birth and 13-digit CNIC number."},400);const [old]=await sql`SELECT status FROM city_to_city_driver_profiles WHERE user_id=${user.id}`;if(old?.status==="approved")return c.json({error:"Your City-to-City car is already approved. Contact Admin to change vehicle details."},409);const [row]=await sql`INSERT INTO city_to_city_driver_profiles(user_id,name,phone,city,date_of_birth,cnic_number,cnic_front_key,cnic_back_key,profile_photo_key,license_number,license_expiry,license_front_key,license_back_key,vehicle_brand,vehicle_model,model_year,vehicle_color,vehicle_number,vehicle_photo_keys,vehicle_document_key,status,rejection_reason) VALUES(${user.id},${String(b.name)},${String(b.phone)},${String(b.city)},${String(b.dateOfBirth)}::date,${String(b.cnicNumber)},${String(b.cnicFrontKey)},${String(b.cnicBackKey)},${b.profilePhotoKey||null},${b.licenseNumber||null},${b.licenseExpiry||null}::date,${b.licenseFrontKey||null},${b.licenseBackKey||null},${String(b.vehicleBrand)},${String(b.vehicleModel)},${Number(b.modelYear)},${String(b.vehicleColor)},${String(b.vehicleNumber)},${b.vehiclePhotoKeys},${String(b.vehicleDocumentKey)},'pending',NULL) ON CONFLICT(user_id) DO UPDATE SET name=EXCLUDED.name,phone=EXCLUDED.phone,city=EXCLUDED.city,date_of_birth=EXCLUDED.date_of_birth,cnic_number=EXCLUDED.cnic_number,cnic_front_key=EXCLUDED.cnic_front_key,cnic_back_key=EXCLUDED.cnic_back_key,profile_photo_key=EXCLUDED.profile_photo_key,license_number=EXCLUDED.license_number,license_expiry=EXCLUDED.license_expiry,license_front_key=EXCLUDED.license_front_key,license_back_key=EXCLUDED.license_back_key,vehicle_brand=EXCLUDED.vehicle_brand,vehicle_model=EXCLUDED.vehicle_model,model_year=EXCLUDED.model_year,vehicle_color=EXCLUDED.vehicle_color,vehicle_number=EXCLUDED.vehicle_number,vehicle_photo_keys=EXCLUDED.vehicle_photo_keys,vehicle_document_key=EXCLUDED.vehicle_document_key,status='pending',rejection_reason=NULL,updated_at=NOW() RETURNING id::text AS id,status`;return c.json(row,201);});
app.get("/app-api/admin/city-to-city/profiles",async(c)=>{if(!(await isAdminConsole(c)))return c.json({error:"Admin access only."},403);const sql=neon(c.env.DATABASE_URL);return c.json(await sql`SELECT id::text AS id,user_id AS "userId",name,phone,city,date_of_birth AS "dateOfBirth",cnic_number AS "cnicNumber",cnic_front_key AS "cnicFrontKey",cnic_back_key AS "cnicBackKey",profile_photo_key AS "profilePhotoKey",license_number AS "licenseNumber",license_expiry AS "licenseExpiry",license_front_key AS "licenseFrontKey",license_back_key AS "licenseBackKey",vehicle_brand AS "vehicleBrand",vehicle_model AS "vehicleModel",model_year AS "modelYear",vehicle_color AS "vehicleColor",vehicle_number AS "vehicleNumber",vehicle_photo_keys AS "vehiclePhotoKeys",vehicle_document_key AS "vehicleDocumentKey",status,rejection_reason AS "rejectionReason",created_at AS "createdAt" FROM city_to_city_driver_profiles ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END,created_at DESC LIMIT 100`);});
app.patch("/app-api/admin/city-to-city/profiles/:id",async(c)=>{if(!(await isAdminConsole(c)))return c.json({error:"Admin access only."},403);const b=await c.req.json(),status=String(b.status??"");if(!["approved","rejected"].includes(status)||(status==="rejected"&&!String(b.rejectionReason??"").trim()))return c.json({error:"Choose approve or provide a rejection reason."},400);const sql=neon(c.env.DATABASE_URL);const [row]=await sql`UPDATE city_to_city_driver_profiles SET status=${status},rejection_reason=${status==="rejected"?String(b.rejectionReason).slice(0,500):null},updated_at=NOW() WHERE id=${c.req.param("id")}::bigint RETURNING id::text AS id,status`;return row?c.json(row):c.json({error:"Profile not found."},404);});
app.get("/app-api/city-to-city/trips",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL);const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id} LIMIT 1`,[profile]=await sql`SELECT id,status FROM city_to_city_driver_profiles WHERE user_id=${user.id} LIMIT 1`;const enabled=await cityToCityEnabled(sql);const trips=await sql`SELECT t.id::text AS id,t.passenger_id::text AS "passengerId",t.passenger_name AS "passengerName",t.passenger_phone AS "passengerPhone",t.pickup_city AS "pickupCity",t.dropoff_city AS "dropoffCity",t.pickup_address AS "pickupAddress",t.dropoff_address AS "dropoffAddress",t.travel_date AS "travelDate",t.travel_time AS "travelTime",t.passengers,t.luggage,t.vehicle_class AS "vehicleClass",t.passenger_offer AS "passengerOffer",t.is_shared AS "isShared",t.payment_method AS "paymentMethod",pp.rating AS "passengerRating",t.status,t.accepted_fare AS "acceptedFare",t.created_at AS "createdAt",t.driver_profile_id::text AS "driverProfileId",dp.name AS "assignedDriverName",dp.phone AS "assignedDriverPhone",dp.vehicle_brand AS "assignedVehicleBrand",dp.vehicle_model AS "assignedVehicleModel",dp.vehicle_number AS "assignedVehicleNumber",(${person?.id??null} IS NOT NULL AND t.passenger_id=${person?.id??null}) AS "isMine",(SELECT json_agg(json_build_object('id',o.id::text,'driverProfileId',o.driver_profile_id::text,'driverName',dp.name,'vehicle',dp.vehicle_brand||' '||dp.vehicle_model,'vehicleNumber',dp.vehicle_number,'fare',o.offered_fare,'status',o.status) ORDER BY o.offered_fare) FROM city_to_city_offers o JOIN city_to_city_driver_profiles dp ON dp.id=o.driver_profile_id WHERE o.trip_id=t.id AND o.status IN ('pending','accepted')) AS offers FROM city_to_city_trips t LEFT JOIN city_to_city_driver_profiles dp ON dp.id=t.driver_profile_id LEFT JOIN passenger_profiles pp ON pp.id=t.passenger_id WHERE (${person?.id??null} IS NOT NULL AND t.passenger_id=${person?.id??null}) OR (${profile?.id??null} IS NOT NULL AND ((${enabled} AND t.status='open') OR t.driver_profile_id=${profile?.id??null})) ORDER BY t.id DESC LIMIT 100`;return c.json(trips);});
app.post("/app-api/city-to-city/trips",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL);if(!(await cityToCityEnabled(sql)))return c.json({error:"City-to-City service is temporarily unavailable."},503);const b=await c.req.json();let [person]=await sql`SELECT id,name,mobile FROM passenger_profiles WHERE user_id=${user.id} LIMIT 1`;if(!person&&String(b.passengerName??"").trim()&&String(b.passengerMobile??"").trim()){[person]=await sql`INSERT INTO passenger_profiles(user_id,name,mobile) VALUES(${user.id},${String(b.passengerName).trim()},${String(b.passengerMobile).trim()}) ON CONFLICT(user_id) WHERE user_id IS NOT NULL DO UPDATE SET name=EXCLUDED.name,mobile=EXCLUDED.mobile RETURNING id,name,mobile`; }const pickupCity=String(b.pickupCity??"").trim(),dropCity=String(b.dropCity??"").trim(),pickupAddress=String(b.pickupAddress??pickupCity).trim(),dropAddress=String(b.dropAddress??dropCity).trim(),date=String(b.travelDate??""),time=String(b.travelTime??""),passengers=Number(b.passengers??1),offer=Number(b.offer??0),shared=b.sharedRide===true,paymentMethod=b.paymentMethod==="Cash"?"Cash":"Other";if(!person||!pickupCity||!dropCity||pickupCity.toLowerCase()===dropCity.toLowerCase()||!pickupAddress||!dropAddress||! /^\d{4}-\d{2}-\d{2}$/.test(date)||date<new Date().toISOString().slice(0,10)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)||!Number.isInteger(passengers)||passengers<1||passengers>7||!["Any Car","Mini","AC","Premium"].includes(String(b.vehicleClass??"Any Car"))||!Number.isFinite(offer)||offer<100||offer>500000)return c.json({error:"Enter valid future travel date, time, car class, cities, addresses, passengers and fare offer."},400);const [row]=await sql`INSERT INTO city_to_city_trips(passenger_id,passenger_name,passenger_phone,pickup_city,dropoff_city,pickup_address,dropoff_address,travel_date,travel_time,passengers,luggage,vehicle_class,passenger_offer,is_shared,payment_method) VALUES(${person.id},${person.name},${person.mobile},${pickupCity},${dropCity},${pickupAddress},${dropAddress},${date}::date,${time},${passengers},${String(b.luggage??"").slice(0,200)},${String(b.vehicleClass??"Any Car")},${offer},${shared},${paymentMethod}) RETURNING id::text AS id,status,passenger_offer AS "passengerOffer",created_at AS "createdAt"`;return c.json(row,201);});
app.patch("/app-api/city-to-city/trips/:id/fare",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json(),fare=Number(b.fare),sql=neon(c.env.DATABASE_URL);if(!Number.isFinite(fare)||fare<100||fare>500000)return c.json({error:"Enter a valid fare."},400);const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id} LIMIT 1`;if(!person)return c.json({error:"Passenger account required."},403);const [row]=await sql`UPDATE city_to_city_trips SET passenger_offer=${fare} WHERE id=${c.req.param("id")}::bigint AND passenger_id=${person.id} AND status='open' AND travel_date>=CURRENT_DATE RETURNING id::text AS id,passenger_offer AS "passengerOffer",status`;return row?c.json(row):c.json({error:"This trip can no longer be updated."},409);});
app.post("/app-api/city-to-city/trips/:id/offer",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL);if(!(await cityToCityEnabled(sql)))return c.json({error:"City-to-City service is temporarily unavailable."},503);const b=await c.req.json(),fare=Number(b.fare);if(!Number.isFinite(fare)||fare<100||fare>500000)return c.json({error:"Enter a valid fare."},400);const [profile]=await sql`SELECT id,status FROM city_to_city_driver_profiles WHERE user_id=${user.id} AND status='approved' LIMIT 1`;if(!profile)return c.json({error:"Admin-approved City-to-City driver profile required."},403);const [busyCity]=await sql`SELECT id FROM city_to_city_trips WHERE driver_profile_id=${profile.id} AND status IN ('assigned','started') LIMIT 1`;const [busyRide]=await sql`SELECT r.id FROM rides r JOIN drivers d ON d.id=r.driver_id JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND r.status IN ('driver assigned','on trip') LIMIT 1`;const [busyCourier]=await sql`SELECT o.id FROM courier_orders o JOIN drivers d ON d.id=o.driver_id JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${user.id} AND o.status IN ('accepted','picked_up') LIMIT 1`;if(busyCity||busyRide||busyCourier)return c.json({error:"Complete your current ride or delivery before sending a City-to-City offer."},409);const [trip]=await sql`SELECT id FROM city_to_city_trips WHERE id=${c.req.param("id")}::bigint AND status='open' AND travel_date>=CURRENT_DATE`;if(!trip)return c.json({error:"This trip is no longer available."},409);const [row]=await sql`INSERT INTO city_to_city_offers(trip_id,driver_profile_id,offered_fare,status) VALUES(${trip.id},${profile.id},${fare},'pending') ON CONFLICT(trip_id,driver_profile_id) DO UPDATE SET offered_fare=EXCLUDED.offered_fare,status='pending',created_at=NOW() RETURNING id::text AS id,offered_fare AS fare,status`;return c.json(row,201);});
app.post("/app-api/city-to-city/trips/:id/choose-offer",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const sql=neon(c.env.DATABASE_URL);if(!(await cityToCityEnabled(sql)))return c.json({error:"City-to-City service is temporarily unavailable."},503);const b=await c.req.json(),[person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id} LIMIT 1`;if(!person)return c.json({error:"Passenger account required."},403);const [offer]=await sql`SELECT o.id,o.driver_profile_id AS "driverProfileId",o.offered_fare AS fare,dp.user_id AS "driverUserId",dp.status AS "driverStatus" FROM city_to_city_offers o JOIN city_to_city_trips t ON t.id=o.trip_id JOIN city_to_city_driver_profiles dp ON dp.id=o.driver_profile_id WHERE o.id=${String(b.offerId??"")}::bigint AND t.id=${c.req.param("id")}::bigint AND t.passenger_id=${person.id} AND t.status='open' AND t.travel_date>=CURRENT_DATE AND o.status='pending'`;if(!offer||offer.driverStatus!=="approved")return c.json({error:"Offer no longer available or driver approval has changed."},409);const [busyCity]=await sql`SELECT id FROM city_to_city_trips WHERE driver_profile_id=${offer.driverProfileId} AND status IN ('assigned','started') LIMIT 1`;const [busyRide]=await sql`SELECT r.id FROM rides r JOIN drivers d ON d.id=r.driver_id JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${offer.driverUserId} AND r.status IN ('driver assigned','on trip') LIMIT 1`;const [busyCourier]=await sql`SELECT o.id FROM courier_orders o JOIN drivers d ON d.id=o.driver_id JOIN driver_applications da ON regexp_replace(da.phone,'\\D','','g')=regexp_replace(d.phone,'\\D','','g') WHERE da.applicant_user_id=${offer.driverUserId} AND o.status IN ('accepted','picked_up') LIMIT 1`;if(busyCity||busyRide||busyCourier)return c.json({error:"This driver is now busy. Please choose another offer."},409);const [chosen]=await sql`UPDATE city_to_city_trips SET driver_profile_id=${offer.driverProfileId},accepted_fare=${offer.fare},status='assigned',assigned_at=NOW() WHERE id=${c.req.param("id")}::bigint AND passenger_id=${person.id} AND status='open' RETURNING id::text AS id,status,accepted_fare AS "acceptedFare"`;if(!chosen)return c.json({error:"Another driver has already been selected."},409);await sql`UPDATE city_to_city_offers SET status=CASE WHEN id=${offer.id} THEN 'accepted' ELSE 'rejected' END WHERE trip_id=${c.req.param("id")}::bigint AND status='pending'`;return c.json(chosen);});
app.patch("/app-api/city-to-city/trips/:id/status",async(c)=>{const user=auth(c).user();if(!user)return c.json({error:"Sign in required"},401);const b=await c.req.json(),next=String(b.status??""),sql=neon(c.env.DATABASE_URL);if(!["started","completed","cancelled"].includes(next))return c.json({error:"Invalid trip status."},400);const [person]=await sql`SELECT id FROM passenger_profiles WHERE user_id=${user.id} LIMIT 1`,[profile]=await sql`SELECT id FROM city_to_city_driver_profiles WHERE user_id=${user.id} AND status='approved' LIMIT 1`;let row:any=null;if(profile&&next!=="cancelled"){row=(await sql`UPDATE city_to_city_trips SET status=${next} WHERE id=${c.req.param("id")}::bigint AND driver_profile_id=${profile.id} AND ((${next}='started' AND status='assigned') OR (${next}='completed' AND status='started')) RETURNING id::text AS id,status`)[0]??null;}else if(person&&next==="cancelled"){row=(await sql`UPDATE city_to_city_trips SET status='cancelled' WHERE id=${c.req.param("id")}::bigint AND passenger_id=${person.id} AND status='open' RETURNING id::text AS id,status`)[0]??null;}return row?c.json(row):c.json({error:"Trip status could not be changed."},409);});

export default app;

export async function page(request: Request, env: Env) {
  const { pathname } = new URL(request.url);
  if (pathname === "/service-worker.js") {
    const body = `/* Capital Rider Web Push service worker */
self.addEventListener("push", (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch {}
  const note = payload.notification || payload;
  event.waitUntil(self.registration.showNotification(note.title || "Capital Rider", {
    body: note.body || "You have a new ride update.",
    icon: "/favicon.ico",
    badge: "/favicon.ico",
    data: note.data || payload.data || { url: "/" },
    tag: note.tag || "capital-rider-update",
    renotify: true
  }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = event.notification.data?.url || "/";
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
    for (const client of clients) {
      if ("focus" in client) { client.navigate(target); return client.focus(); }
    }
    return self.clients.openWindow(target);
  }));
});
`;
    return new Response(body, { status: 200, headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Service-Worker-Allowed": "/",
      "Cache-Control": "no-cache, no-store, must-revalidate"
    }});
  }
  return null;
}
