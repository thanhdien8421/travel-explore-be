import { prisma } from "../lib/prisma.js";

export const createReview = async (
  placeId: string,
  userId: string,
  rating: number,
  comment: string | null
) => {
  // Check if place exists, is active, and is approved
  const place = await prisma.place.findFirst({
    where: { 
      id: placeId,
      isActive: true,
      status: 'APPROVED'
    },
    select: { id: true },
  });

  if (!place) {
    throw new Error("Place not found or not available for review");
  }

  // Create the review and recompute the average atomically.
  const review = await prisma.$transaction(async (tx) => {
    const created = await tx.review.create({
      data: { placeId, userId, rating, comment },
    });
    const { _avg } = await tx.review.aggregate({
      where: { placeId },
      _avg: { rating: true },
    });
    await tx.place.update({
      where: { id: placeId },
      data: { averageRating: Number((_avg.rating ?? 0).toFixed(1)) },
    });
    return created;
  });

  return review;
};
