import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { getJwtSecret } from "../config/auth.js";

export interface AuthRequest extends Request {
  user?: { id: string; role: string };
}

export const authenticateToken = (
  req: AuthRequest,
  res: Response,
  next: NextFunction
) => {
  const authHeader = req.headers["authorization"];
  const token = authHeader?.split(" ")[1];

  if (!token) {
    return res.status(401).json({ error: "Missing token" });
  }

  try {
    const user = jwt.verify(token, getJwtSecret()) as { id: string; role: string };
    req.user = { id: user.id, role: user.role };
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
  }
};

/**
 * Allow only the given roles. Must be used after authenticateToken.
 */
export const requireRole =
  (...roles: string[]) =>
  (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: "Unauthorized: User not found" });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Forbidden: insufficient role" });
    }
    next();
  };

/** Only ADMIN. Must be used after authenticateToken. */
export const requireAdmin = requireRole("ADMIN");

/** Only PARTNER. Must be used after authenticateToken. */
export const requirePartner = requireRole("PARTNER");
