import { existsSync, renameSync } from "node:fs";
import { resolve } from "node:path";

const client = resolve("client");
const source = resolve(client, "page");
const target = resolve(client, "pages");

if (existsSync(target)) {
  console.log("Page imports already prepared.");
} else if (existsSync(source)) {
  renameSync(source, target);
  console.log("Prepared client/pages for Vite imports.");
} else {
  throw new Error("Neither client/page nor client/pages exists.");
}

for (const required of ["Passenger.tsx", "Bookings.tsx", "Login.tsx"]) {
  if (!existsSync(resolve(target, required))) {
    throw new Error(`Required page is missing: client/pages/${required}`);
  }
}
