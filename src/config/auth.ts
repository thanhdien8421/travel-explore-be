/**
 * Single source of truth for the JWT signing secret.
 *
 * Read lazily (not at module load) because in development dotenv is loaded
 * after the route modules are imported. In production a missing secret is a
 * configuration error: fail loudly instead of signing tokens with a guessable
 * fallback.
 */
const DEV_FALLBACK_SECRET = "dev-only-insecure-jwt-secret";

export const getJwtSecret = (): string => {
  const secret = process.env.JWT_SECRET;
  if (secret) return secret;
  if (process.env.NODE_ENV === "production") {
    throw new Error("JWT_SECRET is not configured");
  }
  return DEV_FALLBACK_SECRET;
};

export const JWT_EXPIRY = "7d";
