import express from "express";
import type { Request, Response } from "express";
import axios from "axios";
import { rateLimit } from "express-rate-limit";
import { authenticateToken } from "../middleware/authMiddleware.js";
import { logger } from "../lib/logger.js";

/**
 * Geocoding proxy for the location picker.
 *
 * Some Vietnamese ISPs (e.g. VNPT DNS) do not resolve *.openstreetmap.org, so
 * browsers there cannot call Nominatim directly. The API server can, so the FE
 * goes through here. Only signed-in users (the people adding places) may use it,
 * and it is throttled to stay inside Nominatim's usage policy (max ~1 req/s).
 */
const router = express.Router();

const NOMINATIM_URL = "https://nominatim.openstreetmap.org";
const USER_AGENT = "TravelExploreApp/1.0 (contact@travelexplore.com)";

const geocodeLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  message: { error: "Quá nhiều yêu cầu tìm địa chỉ. Vui lòng thử lại sau." },
});

type NominatimPlace = { lat: string; lon: string; display_name: string };

async function callNominatim(path: string, params: Record<string, string>) {
  const response = await axios.get(`${NOMINATIM_URL}${path}`, {
    params: { format: "json", "accept-language": "vi", ...params },
    headers: { "User-Agent": USER_AGENT },
    timeout: 5000,
  });
  return response.data;
}

function sendGeocodeError(res: Response, error: unknown) {
  logger.warn("Geocoding request failed", { err: error });
  res.status(502).json({ error: "Không thể tra cứu địa chỉ lúc này. Vui lòng thử lại." });
}

// Same address -> same answer: let the browser reuse results for a day.
function cacheForADay(res: Response) {
  res.set("Cache-Control", "private, max-age=86400");
}

/**
 * @swagger
 * /api/geocode/search:
 *   get:
 *     summary: Find coordinates for an address (Nominatim proxy)
 *     tags: [Geocoding]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: q
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Up to 5 matches as { lat, lon, displayName }
 *       400:
 *         description: Missing query
 *       502:
 *         description: Geocoder unavailable
 */
router.get("/search", authenticateToken, geocodeLimiter, async (req: Request, res: Response) => {
  const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
  if (!q || q.length > 200) {
    return res.status(400).json({ error: "Thiếu hoặc sai địa chỉ cần tìm (tối đa 200 ký tự)." });
  }
  try {
    const data = (await callNominatim("/search", { q, limit: "5", countrycodes: "vn" })) as NominatimPlace[];
    cacheForADay(res);
    res.json({
      data: data.map((place) => ({
        lat: Number(place.lat),
        lon: Number(place.lon),
        displayName: place.display_name,
      })),
    });
  } catch (error) {
    sendGeocodeError(res, error);
  }
});

/**
 * @swagger
 * /api/geocode/reverse:
 *   get:
 *     summary: Find the address of a coordinate (Nominatim proxy)
 *     tags: [Geocoding]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: lat
 *         required: true
 *         schema:
 *           type: number
 *       - in: query
 *         name: lon
 *         required: true
 *         schema:
 *           type: number
 *     responses:
 *       200:
 *         description: "{ displayName } or { displayName: null } when nothing is there"
 *       400:
 *         description: Invalid coordinates
 *       502:
 *         description: Geocoder unavailable
 */
router.get("/reverse", authenticateToken, geocodeLimiter, async (req: Request, res: Response) => {
  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return res.status(400).json({ error: "Tọa độ không hợp lệ." });
  }
  try {
    // Round to ~1 m so near-identical clicks share a cache entry.
    const data = (await callNominatim("/reverse", {
      lat: lat.toFixed(5),
      lon: lon.toFixed(5),
    })) as Partial<NominatimPlace>;
    cacheForADay(res);
    res.json({ displayName: data.display_name ?? null });
  } catch (error) {
    sendGeocodeError(res, error);
  }
});

export default router;
