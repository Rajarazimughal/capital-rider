
import { useState } from "react";
import { Car, Star, MapPin, Clock } from "lucide-react";
import { useDrivers, useRides, useLocations, useUpdateDriver, TODAY, shortPlaceName } from "../data";
import type { Driver, Ride, Location } from "../data";
import { PageHeader } from "../components/PageHeader";
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from "../components/Select";
import { Switch } from "../components/Switch";
import { Label } from "../components/Label";
import { Card } from "../components/Card";
import { Badge } from "../components/Badge";
import { List, ListItem } from "../components/List";
import { Media } from "../components/Media";
import { EmptyState } from "../components/EmptyState";

const STATUS_TONE = {
  open: "info",
  scheduled: "info",
  "driver assigned": "warning",
  "on trip": "success",
  completed: "neutral",
  cancelled: "error",
} as const;

const AVAILABILITY_TONE = {
  available: "success",
  "on trip": "warning",
  offline: "neutral",
} as const;

function formatTime(value: string): string {
  const d = new Date(value);
  return d.toLocaleTimeString("en-PK", { hour: "numeric", minute: "2-digit" });
}

function placeName(locations: Location[], id: string, savedName?:string): string {
  return shortPlaceName(savedName ?? locations.find((l) => l.id === String(id))?.name);
}

function DriverCard({ driver }: { driver: Driver }) {
  const updateDriver = useUpdateDriver();
  const online = driver.availability !== "offline";
  return (
    <Card>
      <div className="flex items-center gap-4">
        <Media initials={driver.name} shape="circle" size="lg" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-semibold">{driver.name}</p>
          <p className="text-sm text-secondary">
            {driver.carType} · {driver.carModel ?? ""} · {driver.carNumber}
          </p>
          <p className="mt-1 flex items-center gap-1 text-sm text-secondary">
            <Star className="size-4" /> {driver.rating.toFixed(1)}
          </p>
        </div>
      </div>
      <div className="mt-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Switch
            id="availability"
            checked={online}
            onCheckedChange={(on) =>
              updateDriver(driver.id, { availability: on ? "available" : "offline" })
            }
          />
          <Label htmlFor="availability">{online ? "Online" : "Offline"}</Label>
        </div>
        <Badge tone={AVAILABILITY_TONE[driver.availability]}>{driver.availability}</Badge>
      </div>
    </Card>
  );
}

function BookingRow({ ride, locations }: { ride: Ride; locations: Location[] }) {
  return (
    <ListItem
      leading={<Media icon={<Car />} />}
      title={ride.riderName}
      description={
        <span className="flex flex-col gap-0.5">
          <span className="flex items-center gap-1">
            <MapPin className="size-3.5 shrink-0" />
            {placeName(locations, ride.pickupLocationId, ride.pickupLocationName)}
          </span>
          <span className="flex items-center gap-1">
            <MapPin className="size-3.5 shrink-0" />
            {placeName(locations, ride.dropoffLocationId, ride.dropoffLocationName)}
          </span>
          <span className="flex items-center gap-1">
            <Clock className="size-3.5 shrink-0" />
            {formatTime(ride.pickupTime)} · {ride.carType}
          </span>
        </span>
      }
      trailing={
        <div className="flex flex-col items-end gap-1">
          <Badge tone={STATUS_TONE[ride.status]}>{ride.status==="open"?"Searching for driver":ride.status}</Badge>
          <span className="text-sm font-semibold tabular-nums">PKR {ride.fare.toLocaleString("en-PK")}</span>
        </div>
      }
    />
  );
}

export default function MePage() {
  const drivers = useDrivers();
  const rides = useRides();
  const locations = useLocations();
  const [driverId, setDriverId] = useState<string>("");

  const driver = drivers.find((d) => d.id === driverId);
  const updateDriver = useUpdateDriver();
  const models = driver?.carType === "Mini" ? ["Alto", "Cultus", "Wagon R"] : driver?.carType === "AC" ? ["Corolla", "Honda City", "Yaris"] : driver?.carType === "Bike" ? ["Bike"] : driver?.carType === "Rickshaw" ? ["Rickshaw"] : [];
  const mine = rides.filter((r) => r.driverId === driverId && r.status !== "cancelled");
  const commissionSaved = 0;
  const today = mine
    .filter((r) => r.pickupTime.slice(0, 10) === TODAY)
    .sort((a, b) => a.pickupTime.localeCompare(b.pickupTime));
  const upcoming = mine
    .filter((r) => r.pickupTime.slice(0, 10) > TODAY)
    .sort((a, b) => a.pickupTime.localeCompare(b.pickupTime));

  return (
    <>
      <PageHeader title="Profile" />
      <Card className="space-y-1 border border-success/30 bg-success/5 p-4"><p className="text-base font-bold">0% Commission — 100% of Your Fare</p><p className="text-sm">Fare and distance are shown before you accept</p><p className="text-sm">No hidden charges</p><p className="pt-2 text-sm font-semibold">Commission deducted: PKR {commissionSaved.toFixed(0)}</p></Card>

      <Select value={driverId} onValueChange={setDriverId}>
        <SelectTrigger aria-label="Driver">
          <SelectValue placeholder="Pick your name" />
        </SelectTrigger>
        <SelectContent>
          {drivers.map((d) => (
            <SelectItem key={d.id} value={d.id}>
              {d.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {driver ? (
        <>
          <DriverCard driver={driver} /><Card className="space-y-3 p-4"><div><p className="font-semibold">Service Preferences</p><p className="text-xs text-secondary">Choose which requests you want to receive. You can change this anytime.</p></div><div className="flex items-center justify-between gap-3"><div><p className="text-sm font-medium">Passenger Rides</p><p className="text-xs text-secondary">Receive passenger pickup requests</p></div><Switch id="accepts-rides" checked={driver.acceptsRides!==false} onCheckedChange={on=>updateDriver(driver.id,{acceptsRides:on})}/></div><div className="flex items-center justify-between gap-3"><div><p className="text-sm font-medium">Courier / Parcel Delivery</p><p className="text-xs text-secondary">Receive parcel pickup and delivery requests</p></div><Switch id="accepts-courier" checked={driver.acceptsCourier===true} onCheckedChange={on=>updateDriver(driver.id,{acceptsCourier:on})}/></div><p className="text-xs text-secondary">Turn on either service or both. If both are off, you will not receive new requests.</p></Card><Card className="space-y-2 p-4"><p className="font-semibold">Payments</p><p className="text-sm text-secondary">Capital Rider is cash-only. No JazzCash or Easypaisa collection is enabled.</p><p className="text-sm font-semibold">Commission: 0%</p></Card>
          <Card className="space-y-2"><Label>Vehicle model</Label><Select value={driver.carModel ?? ""} onValueChange={(value) => updateDriver(driver.id, { carModel: value })}><SelectTrigger aria-label="Vehicle model"><SelectValue placeholder="Choose vehicle model" /></SelectTrigger><SelectContent>{models.map((model) => <SelectItem key={model} value={model}>{model}</SelectItem>)}</SelectContent></Select></Card>

          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-secondary">Today</h2>
            <List
              emptyState={
                <EmptyState icon={<Car />} title="No rides today" description="Rides booked for today appear here." />
              }
            >
              {today.map((ride) => (
                <BookingRow key={ride.id} ride={ride} locations={locations} />
              ))}
            </List>
          </section>

          <section className="space-y-2">
            <h2 className="text-sm font-semibold text-secondary">Upcoming</h2>
            <List
              emptyState={
                <EmptyState icon={<Clock />} title="No upcoming rides" description="Future bookings appear here." />
              }
            >
              {upcoming.map((ride) => (
                <BookingRow key={ride.id} ride={ride} locations={locations} />
              ))}
            </List>
          </section>
        </>
      ) : (
        <EmptyState icon={<Car />} title="Pick your name" description="Choose your name to see your bookings." />
      )}
    </>
  );
}
// build_app a0ef4956
