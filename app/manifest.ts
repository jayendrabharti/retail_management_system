import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/staff",
    name: "SEED Warehouse",
    short_name: "SEED",
    description: "Inventory, picking and shipments for SEED staff",
    start_url: "/staff",
    scope: "/",
    display: "standalone",
    background_color: "#0f172a",
    theme_color: "#0f172a",
    icons: [
      { src: "/pwa/seed-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/pwa/seed-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/pwa/seed-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}

