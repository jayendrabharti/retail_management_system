import type { NextConfig } from "next";

const imagePatterns: NonNullable<NonNullable<NextConfig["images"]>["remotePatterns"]> = [];
try {
  const storage = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
  if (storage.protocol === "https:" || storage.origin === "http://127.0.0.1:55431") {
    imagePatterns.push({
      protocol: storage.protocol === "https:" ? "https" : "http",
      hostname: storage.hostname,
      port: storage.port,
      pathname: "/storage/v1/object/public/**",
    });
  }
} catch { /* Build without remote images when Supabase is not configured. */ }

const nextConfig: NextConfig = {
  outputFileTracingRoot: process.cwd(),
  async headers() {
    return [
      { source: "/staff", headers: [{ key: "Cache-Control", value: "private, no-store, max-age=0" }] },
      { source: "/seed-staff-sw.js", headers: [
        { key: "Cache-Control", value: "no-cache" }, { key: "Service-Worker-Allowed", value: "/" },
      ] },
    ];
  },
  images: {
    remotePatterns: imagePatterns,
  },
};

export default nextConfig;
