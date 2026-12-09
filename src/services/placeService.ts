import type { PlaceSummary, PlaceDetail } from "../types/place.types.js";
import { getImageUrl } from "../lib/supabase.js";
import { prisma } from "../lib/prisma.js";
import { Prisma, PlaceStatus } from "../generated/prisma/client.js";

// Helper function to remove Vietnamese diacritics
const removeDiacritics = (str: string): string => {
  return str
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D");
};

interface SearchOptions {
  q?: string;
  category?: string;
  ward?: string;
  district?: string;
  sortBy?: string;
  limit?: number;
  page?: number;
}

interface SearchResponse {
  data: PlaceSummary[];
  pagination: {
    totalItems: number;
    totalPages: number;
    currentPage: number;
  };
}


export const getFeaturedPlaces = async (limit: number = 10): Promise<PlaceSummary[]> => {
  const places = await prisma.place.findMany({
    where: { isFeatured: true, isActive: true, status: PlaceStatus.APPROVED },
    take: limit,
    select: {
      id: true,
      name: true,
      description: true,
      slug: true,
      ward: true,
      district: true,
      latitude: true,
      longitude: true,
      coverImageUrl: true,
      averageRating: true,
      categories: {
        select: {
          category: {
            select: {
              id: true,
              name: true,
              slug: true,
            },
          },
        },
      },
      images: {
        select: {
          id: true,
          imageUrl: true,
          isCover: true,
        },
        orderBy: { createdAt: 'desc' as const },
      },
    },
  });

  return places.map((p: typeof places[0]) => {
    // Get cover image from images array if available
    const coverImage = p.images?.find(img => img.isCover);
    const cover_image_url = coverImage ? getImageUrl(coverImage.imageUrl) : getImageUrl(p.coverImageUrl);
    
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      slug: p.slug,
      ward: p.ward,
      district: p.district,
      latitude: p.latitude?.toNumber() ?? null,
      longitude: p.longitude?.toNumber() ?? null,
      cover_image_url,
      average_rating: p.averageRating?.toNumber() ?? 0,
      categories: p.categories.map(pc => pc.category),
    };
  });
};

export const getAllPlaces = async (limit: number = 10): Promise<PlaceSummary[]> => {
  const places = await prisma.place.findMany({
    where: { isActive: true, status: PlaceStatus.APPROVED },
    take: limit,
    select: {
      id: true,
      name: true,
      description: true,
      slug: true,
      ward: true,
      district: true,
      latitude: true,
      longitude: true,
      coverImageUrl: true,
      averageRating: true,
      categories: {
        select: {
          category: {
            select: {
              id: true,
              name: true,
              slug: true,
            },
          },
        },
      },
      images: {
        select: {
          id: true,
          imageUrl: true,
          isCover: true,
        },
        orderBy: { createdAt: 'desc' as const },
      },
    },
  });

  return places.map((p: typeof places[0]) => {
    // Get cover image from images array if available
    const coverImage = p.images?.find(img => img.isCover);
    const cover_image_url = coverImage ? getImageUrl(coverImage.imageUrl) : getImageUrl(p.coverImageUrl);
    
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      slug: p.slug,
      ward: p.ward,
      district: p.district,
      latitude: p.latitude?.toNumber() ?? null,
      longitude: p.longitude?.toNumber() ?? null,
      cover_image_url,
      average_rating: p.averageRating?.toNumber() ?? 0,
      categories: p.categories.map(pc => pc.category),
    };
  });
};

export const searchPlaces = async (options: SearchOptions): Promise<SearchResponse> => {
  const {
    q = "",
    category = "",
    ward = "",
    district = "",
    sortBy = "name_asc",
    limit = 10,
    page = 1,
  } = options;

  const skip = (page - 1) * limit;

  // Build where clause
  const where: Prisma.PlaceWhereInput = { isActive: true, status: PlaceStatus.APPROVED };

  // Search by name, description, or full_address_generated (case-insensitive)
  if (q) {
    where.OR = [
      {
        name: {
          contains: q,
          mode: "insensitive",
        },
      },
      {
        description: {
          contains: q,
          mode: "insensitive",
        },
      },
      {
        fullAddressGenerated: {
          contains: q,
          mode: "insensitive",
        },
      },
    ];
    // Slugs are diacritic-free ("cho-ben-thanh"), so "ben thanh" still finds
    // "Chợ Bến Thành" when the visitor types without Vietnamese accents.
    const slugQuery = removeDiacritics(q).toLowerCase().trim().replace(/\s+/g, "-");
    if (slugQuery) {
      where.OR.push({ slug: { contains: slugQuery } });
    }
  }

  // Filter by ward (primary filter)
  if (ward) {
    where.ward = {
      equals: ward,
      mode: "insensitive",
    };
  }

  // Filter by district (secondary filter - for backward compatibility)
  if (district && !ward) {
    where.district = {
      equals: district,
      mode: "insensitive",
    };
  }

  // Filter by category (Many-to-Many)
  if (category) {
    where.categories = {
      some: {
        category: {
          slug: {
            in: category.split(",").map(c => c.trim()),
          },
        },
      },
    };
  }

  // Sort options
  let orderBy: Prisma.PlaceOrderByWithRelationInput = { name: "asc" };
  if (sortBy === "rating_desc") {
    orderBy = { averageRating: "desc" };
  } else if (sortBy === "rating_asc") {
    orderBy = { averageRating: "asc" };
  } else if (sortBy === "name_desc") {
    orderBy = { name: "desc" };
  } else if (sortBy === "newest") {
    orderBy = { createdAt: "desc" };
  }

  // Get total count
  const totalItems = await prisma.place.count({ where });
  const totalPages = Math.ceil(totalItems / limit);

  // Get paginated results
  const places = await prisma.place.findMany({
    where,
    select: {
      id: true,
      name: true,
      description: true,
      slug: true,
      ward: true,
      district: true,
      latitude: true,
      longitude: true,
      coverImageUrl: true,
      averageRating: true,
      categories: {
        select: {
          category: {
            select: {
              id: true,
              name: true,
              slug: true,
            },
          },
        },
      },
      images: {
        select: {
          id: true,
          imageUrl: true,
          isCover: true,
        },
        orderBy: { createdAt: 'desc' as const },
      },
    },
    orderBy,
    skip,
    take: limit,
  });

  const data = places.map((p: typeof places[0]) => {
    // Get cover image from images array if available
    const coverImage = p.images?.find(img => img.isCover);
    const cover_image_url = coverImage ? getImageUrl(coverImage.imageUrl) : getImageUrl(p.coverImageUrl);
    
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      slug: p.slug,
      ward: p.ward,
      district: p.district,
      latitude: p.latitude?.toNumber() ?? null,
      longitude: p.longitude?.toNumber() ?? null,
      cover_image_url,
      average_rating: p.averageRating?.toNumber() ?? 0,
      categories: p.categories.map(pc => pc.category),
    };
  });

  return {
    data,
    pagination: {
      totalItems,
      totalPages,
      currentPage: page,
    },
  };
};

/**
 * Lấy chi tiết một địa điểm theo slug
 * Admin/Partner/Contributor có thể xem mọi trạng thái
 * Public users chỉ xem được APPROVED
 */
export const getPlaceBySlug = async (slug: string, userId?: string, userRole?: string): Promise<PlaceDetail | null> => {
  
  // Check if user has elevated privileges (can view all statuses)
  const canViewAllStatuses = userRole === 'ADMIN' || userRole === 'PARTNER' || userRole === 'CONTRIBUTOR';
  
  // Query 1: Get main place data
  // Admin/Partner/Contributor can view any status, public users only see APPROVED
  const place = await prisma.place.findFirst({
    where: { 
      slug,
      isActive: true,
      ...(canViewAllStatuses ? {} : { status: PlaceStatus.APPROVED })
    },
    select: {
      id: true,
      name: true,
      slug: true,
      description: true,
      fullAddressGenerated: true,
      streetAddress: true,
      ward: true,
      district: true,
      provinceCity: true,
      latitude: true,
      longitude: true,
      coverImageUrl: true,
      openingHours: true,
      priceInfo: true,
      contactInfo: true,
      tipsNotes: true,
      summary: true,
      isFeatured: true,
      averageRating: true,
      isActive: true,
      status: true,
      createdAt: true,
      updatedAt: true,
    },
  });

  if (!place) return null;

  // Run queries 2, 3 in parallel (removed reviews query)
  const [images, visit] = await Promise.all([
    // Query 2: Get images
    prisma.placeImage.findMany({
      where: { placeId: place.id },
      select: {
        id: true,
        imageUrl: true,
        caption: true,
        isCover: true,
      },
    }),
    // Query 3: Check if user visited (only if userId provided)
    userId ? prisma.userVisit.findFirst({
      where: {
        placeId: place.id,
        userId: userId,
      },
      select: { id: true },
    }) : Promise.resolve(null),
  ]);

  
  // Get cover image from images array if available, fallback to coverImageUrl
  const coverImage = images?.find(img => img.isCover);
  const cover_image_url = coverImage ? getImageUrl(coverImage.imageUrl) : getImageUrl(place.coverImageUrl);
  
  const result: PlaceDetail = {
    id: place.id,
    name: place.name,
    slug: place.slug,
    description: place.description,
    address_text: place.fullAddressGenerated,
    street_address: place.streetAddress,
    ward: place.ward,
    district: place.district,
    city: place.provinceCity,
    latitude: place.latitude?.toNumber() ?? null,
    longitude: place.longitude?.toNumber() ?? null,
    cover_image_url,
    opening_hours: place.openingHours,
    price_info: place.priceInfo,
    contact_info: place.contactInfo,
    tips_notes: place.tipsNotes,
    summary: place.summary,
    is_featured: place.isFeatured,
    average_rating: place.averageRating?.toNumber() ?? 0,
    created_at: place.createdAt,
    updated_at: place.updatedAt,
    images: images.map((img) => ({
      id: img.id,
      image_url: getImageUrl(img.imageUrl),
      caption: img.caption,
      is_cover: img.isCover,
    })),
    reviews: [], // Empty - will be fetched separately
    visited: !!visit,
  };

  return result;
};

