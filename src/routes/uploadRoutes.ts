import express from "express";
import type { Request, Response } from "express";
import { authenticateToken, type AuthRequest } from "../middleware/authMiddleware.js";
import { createClient } from "@supabase/supabase-js";
import { prisma } from "../lib/prisma.js";

const router = express.Router();

// Initialize Supabase Admin Client (uses service role key - bypasses RLS)
// Lazy initialization - only when needed
let supabase: any = null;

const getSupabaseAdmin = () => {
  if (supabase) return supabase;

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseServiceKey) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
  }

  supabase = createClient(supabaseUrl, supabaseServiceKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });

  return supabase;
};

const storageBucket = "images";

/**
 * @swagger
 * /api/upload/signed-url:
 *   post:
 *     summary: Get signed upload URL for image
 *     description: Generate a signed URL for uploading an image to Supabase Storage
 *     tags: [Upload]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               fileName:
 *                 type: string
 *                 description: File name for the image (e.g., "slug-name.jpg")
 *             required:
 *               - fileName
 *           example:
 *             fileName: "dinh-doc-lap.jpg"
 *     responses:
 *       200:
 *         description: Signed URL generated successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 signedUrl:
 *                   type: string
 *                   description: Signed URL for uploading
 *                 fileName:
 *                   type: string
 *                   description: The file name
 *       400:
 *         description: Missing fileName
 *       401:
 *         description: Unauthorized
 *       500:
 *         description: Server error
 */
/** ADMIN can manage any place's images; others only places they created. */
const canManagePlace = async (user: AuthRequest["user"], placeId: string): Promise<boolean> => {
  if (!user) return false;
  if (user.role === "ADMIN") return true;
  const place = await prisma.place.findUnique({ where: { id: placeId }, select: { createdById: true } });
  return !!place && place.createdById === user.id;
};

router.post("/signed-url", authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const { fileName, placeId, isCover, caption } = req.body;

    if (!fileName || typeof fileName !== "string") {
      return res.status(400).json({ error: "fileName is required and must be a string" });
    }

    // Validate file name (prevent directory traversal)
    if (fileName.includes("/") || fileName.includes("\\") || fileName.includes("..")) {
      return res.status(400).json({ error: "Invalid file name" });
    }

    if (placeId !== undefined && placeId !== null && typeof placeId !== "string") {
      return res.status(400).json({ error: "placeId must be a string" });
    }
    if (placeId && !(await canManagePlace(req.user, placeId))) {
      return res.status(403).json({ error: "Not authorized to add images to this place" });
    }

    const supabaseClient = getSupabaseAdmin();
    const { data, error } = await supabaseClient.storage
      .from(storageBucket)
      .createSignedUploadUrl(fileName);

    if (error) {
      console.error("Error creating signed upload URL:", error);
      return res.status(500).json({ error: "Failed to generate signed URL" });
    }

    // If placeId provided, save image record to database. The id is returned so
    // the client can delete the row again if its upload to storage fails.
    let imageId: string | undefined;
    if (placeId) {
      try {
        const image = await prisma.placeImage.create({
          data: {
            placeId,
            imageUrl: fileName,
            isCover: isCover === true,
            caption: caption || undefined,
          },
          select: { id: true },
        });
        imageId = image.id;
      } catch (dbError) {
        // Don't fail the whole request if DB save fails - upload can still proceed
        console.error("Failed to save image record:", dbError);
      }
    }

    return res.json({
      signedUrl: data.signedUrl,
      fileName: fileName,
      ...(imageId ? { imageId } : {}),
    });
  } catch (error) {
    console.error("Error in signed-url endpoint:", error);
    return res.status(500).json({ error: "Internal server error" });
  }
});

// DELETE /api/upload/image/:imageId - Delete image from storage and database
router.delete("/image/:imageId", authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const { imageId } = req.params;

    if (!imageId) {
      return res.status(400).json({ error: "imageId is required" });
    }

    const imageRecord = await prisma.placeImage.findUnique({
      where: { id: imageId },
    });

    if (!imageRecord) {
      return res.status(404).json({ error: "Image not found" });
    }
    if (!(await canManagePlace(req.user, imageRecord.placeId))) {
      return res.status(403).json({ error: "Not authorized to delete this image" });
    }

    // Delete from Supabase Storage (continue with DB deletion even if this fails)
    const supabaseClient = getSupabaseAdmin();
    const { error: storageError } = await supabaseClient.storage
      .from(storageBucket)
      .remove([imageRecord.imageUrl]);

    if (storageError) {
      console.warn("Failed to delete image from storage:", storageError);
    }

    await prisma.placeImage.delete({
      where: { id: imageId },
    });

    return res.json({
      message: "Image deleted successfully",
      imageId,
    });
  } catch (error) {
    console.error("Error deleting image:", error);
    return res.status(500).json({ error: "Failed to delete image" });
  }
});

// PATCH /api/upload/image/:imageId - Update image metadata (cover flag, caption)
router.patch("/image/:imageId", authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const { imageId } = req.params;
    let { isCover, caption } = req.body;

    if (!imageId) {
      return res.status(400).json({ error: "imageId is required" });
    }

    // Convert isCover to boolean if it's a string
    if (typeof isCover === "string") {
      isCover = isCover === "true";
    }

    const existingImage = await prisma.placeImage.findUnique({
      where: { id: imageId },
    });

    if (!existingImage) {
      return res.status(404).json({ error: "Image not found" });
    }
    if (!(await canManagePlace(req.user, existingImage.placeId))) {
      return res.status(403).json({ error: "Not authorized to update this image" });
    }

    // Setting this image as cover: unset other covers for the same place atomically
    if (isCover === true) {
      await prisma.$transaction(async (tx) => {
        await tx.placeImage.updateMany({
          where: {
            placeId: existingImage.placeId,
            isCover: true,
          },
          data: {
            isCover: false,
          },
        });

        await tx.placeImage.update({
          where: { id: imageId },
          data: {
            isCover: true,
            ...(caption !== undefined && { caption }),
          },
        });
      });

      return res.json({
        message: "Image updated successfully",
        image: {
          id: existingImage.id,
          image_url: existingImage.imageUrl,
          caption: caption !== undefined ? caption : existingImage.caption,
          is_cover: true,
        },
      });
    }

    // Just update the metadata without changing cover status
    const updateData: { isCover?: boolean; caption?: string } = {};
    if (isCover !== undefined) {
      updateData.isCover = Boolean(isCover);
    }
    if (caption !== undefined) {
      updateData.caption = caption;
    }

    if (Object.keys(updateData).length === 0) {
      return res.json({
        message: "No updates made",
        image: {
          id: existingImage.id,
          image_url: existingImage.imageUrl,
          caption: existingImage.caption,
          is_cover: existingImage.isCover,
        },
      });
    }

    const updatedImage = await prisma.placeImage.update({
      where: { id: imageId },
      data: updateData,
    });

    return res.json({
      message: "Image updated successfully",
      image: {
        id: updatedImage.id,
        image_url: updatedImage.imageUrl,
        caption: updatedImage.caption,
        is_cover: updatedImage.isCover,
      },
    });
  } catch (error) {
    console.error("Error updating image:", error);
    return res.status(500).json({ error: "Failed to update image" });
  }
});

export default router;
