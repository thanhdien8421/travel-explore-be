/**
 * Data health check for places and their images.
 *
 *   npm run data:health              # report only, changes nothing
 *   npm run data:health -- --apply   # also fix what can be fixed safely
 *
 * Checks (and fixes with --apply):
 *  1. Image rows whose file is missing in storage  -> row deleted (the page showed a broken image)
 *  2. Oversized originals (> 500 KB)               -> re-encoded at <= 1920 px, same path and format;
 *                                                     the original is first copied to originals/<path>
 *  3. Public places without coordinates             -> geocoded via Nominatim (not on the map otherwise)
 *  4. Place names with leading/trailing spaces      -> trimmed (slug left alone so links keep working)
 *
 * Needs DATABASE_URL, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (from .env).
 */
import "dotenv/config";
import sharp from "sharp";
import { createClient } from "@supabase/supabase-js";
import { prisma } from "../src/lib/prisma.ts";

const APPLY = process.argv.includes("--apply");
const BUCKET = process.env.STORAGE_BUCKET || "images";
const MAX_BYTES = 500 * 1024;
const MAX_DIMENSION = 1920;

const supabaseUrl = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !serviceKey) {
  console.error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
  process.exit(1);
}
const storage = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } }).storage.from(BUCKET);
const publicUrl = (path: string) => `${supabaseUrl}/storage/v1/object/public/${BUCKET}/${path}`;
const isStoragePath = (path: string | null): path is string => !!path && !/^https?:\/\//.test(path) && !path.startsWith("/");

const kb = (bytes: number) => `${Math.round(bytes / 1024)} KB`;
let issues = 0;
let fixed = 0;

console.log(APPLY ? "Mode: APPLY (fixing)\n" : "Mode: report only (add --apply to fix)\n");

/* 1 + 2: images ----------------------------------------------------------- */
const places = await prisma.place.findMany({
  select: {
    id: true,
    name: true,
    slug: true,
    status: true,
    isActive: true,
    latitude: true,
    longitude: true,
    streetAddress: true,
    ward: true,
    district: true,
    provinceCity: true,
    coverImageUrl: true,
    images: { select: { id: true, imageUrl: true } },
  },
});

const paths = new Map<string, { placeName: string; imageRowIds: string[]; isCoverField: boolean }>();
for (const place of places) {
  if (isStoragePath(place.coverImageUrl)) {
    const entry = paths.get(place.coverImageUrl) ?? { placeName: place.name, imageRowIds: [], isCoverField: false };
    entry.isCoverField = true;
    paths.set(place.coverImageUrl, entry);
  }
  for (const image of place.images) {
    if (!isStoragePath(image.imageUrl)) continue;
    const entry = paths.get(image.imageUrl) ?? { placeName: place.name, imageRowIds: [], isCoverField: false };
    entry.imageRowIds.push(image.id);
    paths.set(image.imageUrl, entry);
  }
}

console.log(`== Images (${paths.size} files referenced)`);
for (const [path, ref] of paths) {
  const res = await fetch(publicUrl(path));
  if (!res.ok) {
    issues++;
    console.log(`  MISSING  ${path}  (${ref.placeName})`);
    if (APPLY && ref.imageRowIds.length) {
      await prisma.placeImage.deleteMany({ where: { id: { in: ref.imageRowIds } } });
      console.log(`           -> deleted ${ref.imageRowIds.length} image row(s)`);
      fixed++;
    }
    if (ref.isCoverField) console.log("           -> also used as coverImageUrl: set a new cover in the admin form");
    continue;
  }

  const original = Buffer.from(await res.arrayBuffer());
  if (original.length <= MAX_BYTES) continue;

  const image = sharp(original, { failOn: "none" }).rotate();
  const meta = await image.metadata();
  const format = meta.format;
  if (format !== "jpeg" && format !== "png" && format !== "webp") continue;
  if ((meta.pages ?? 1) > 1) continue; // animated: leave alone

  const resized = image.resize({ width: MAX_DIMENSION, height: MAX_DIMENSION, fit: "inside", withoutEnlargement: true });
  const output =
    format === "jpeg"
      ? await resized.jpeg({ quality: 80, mozjpeg: true }).toBuffer()
      : format === "png"
        ? await resized.png({ palette: true, quality: 80, compressionLevel: 9 }).toBuffer()
        : await resized.webp({ quality: 80 }).toBuffer();

  if (output.length >= original.length * 0.8) continue; // not worth it
  issues++;
  console.log(`  LARGE    ${path}  ${kb(original.length)} -> ${kb(output.length)}  (${meta.width}x${meta.height}, ${ref.placeName})`);

  if (APPLY) {
    const contentType = res.headers.get("content-type") ?? `image/${format}`;
    const backup = await storage.upload(`originals/${path}`, original, { contentType, upsert: false });
    if (backup.error && !/exists|duplicate/i.test(backup.error.message)) {
      console.log(`           !! backup failed (${backup.error.message}); original left untouched`);
      continue;
    }
    const upload = await storage.upload(path, output, { contentType, upsert: true, cacheControl: "2592000" });
    if (upload.error) {
      console.log(`           !! upload failed: ${upload.error.message}`);
      continue;
    }
    console.log(`           -> replaced (original kept at originals/${path})`);
    fixed++;
  }
}

/* 3: coordinates ---------------------------------------------------------- */
console.log("\n== Public places without coordinates");
for (const place of places) {
  if (place.status !== "APPROVED" || !place.isActive) continue;
  if (place.latitude != null && place.longitude != null) continue;
  issues++;
  // Most precise first. OSM rarely knows house numbers in HCMC, so the last
  // query (street + ward) usually lands on the right street, not the door.
  const queries = [
    `${place.name.trim()}, Hồ Chí Minh`,
    [place.streetAddress, place.ward, place.district, place.provinceCity].filter(Boolean).join(", "),
    place.streetAddress ? `${place.streetAddress}, ${place.ward.replace(/^Phường\s+/i, "")}, Hồ Chí Minh` : "",
  ].filter(Boolean);
  let found: { lat: string; lon: string; display_name: string; class?: string } | undefined;
  for (const q of queries) {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=vn&q=${encodeURIComponent(q)}`;
    const res = await fetch(url, { headers: { "User-Agent": "TravelExploreApp/1.0 (data-health script)" } });
    const data = res.ok ? ((await res.json()) as Array<{ lat: string; lon: string; display_name: string; class?: string }>) : [];
    found = data[0];
    await new Promise((r) => setTimeout(r, 1100)); // Nominatim policy: max 1 request/second
    if (found) break;
  }
  if (!found) {
    console.log(`  NO COORDS  ${place.name}  -> not found by geocoder; set it with the map picker in the admin form`);
    continue;
  }
  const approximate = found.class === "highway" ? " [street-level: fine-tune the pin in the admin form]" : "";
  console.log(`  NO COORDS  ${place.name}  -> ${found.lat}, ${found.lon} (${found.display_name})${approximate}`);
  if (APPLY) {
    await prisma.place.update({
      where: { id: place.id },
      data: { latitude: Number(found.lat), longitude: Number(found.lon) },
    });
    console.log("             -> saved");
    fixed++;
  }
}

/* 4: names ---------------------------------------------------------------- */
console.log("\n== Names with stray spaces");
for (const place of places) {
  if (place.name === place.name.trim()) continue;
  issues++;
  console.log(`  SPACES  "${place.name}"`);
  if (APPLY) {
    await prisma.place.update({ where: { id: place.id }, data: { name: place.name.trim() } });
    console.log("          -> trimmed");
    fixed++;
  }
}

console.log(`\n${issues} issue(s) found${APPLY ? `, ${fixed} fixed` : ""}.`);
await prisma.$disconnect();
