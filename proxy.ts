import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

const privateResources = [
  /^\/(inventory|analytics)\/export\/?$/,
  /^\/inventory\/packing\/[^/]+\/slip\/[^/]+\/?$/,
  /^\/bills\/(documents\/[^/]+|channels\/[^/]+\/exports\/[^/]+)\/?$/,
  /^\/settings\/edi\/[^/]+\/raw\/[^/]+\/?$/,
  /^\/external-tabs\/[^/]+\/(frame|open)\/?$/,
];

const privateCache = "private, no-store, max-age=0";

/**
 * Proxy for route protection and authentication handling
 * - Protects main application routes from unauthenticated access
 * - Redirects authenticated users away from auth pages
 * - Uses Supabase Auth for session management
 */
export async function proxy(request: NextRequest) {
  const path = new URL(request.url).pathname;

  // Define routes that require authentication
  const protectedRoutes = [
    "/dashboard",
    "/parties",
    "/inventory",
    "/bills",
    "/analytics",
    "/account_settings",
    "/settings",
    "/external-tabs",
  ];

  // Define authentication-related routes (login/signup)
  const authRoutes = ["/login", "/signup"];

  const isProtectedRoute = protectedRoutes.some(
    (route) => path === route || path.startsWith(`${route}/`),
  );
  const isAuthRoute = authRoutes.includes(path);

  if (!isProtectedRoute && !isAuthRoute) return NextResponse.next();
  const refresh = NextResponse.next();
  const supabaseClient = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll(cookies, headers) {
          for (const { name, value, options } of cookies) {
            request.cookies.set(name, value);
            refresh.cookies.set(name, value, options);
          }
          for (const [name, value] of Object.entries(headers)) refresh.headers.set(name, value);
        },
      },
    },
  );

  const { data: { user } } = await supabaseClient.auth.getUser();

  const refreshedCookies = refresh.cookies.getAll();
  const requestOverride = refreshedCookies.length ? { request: { headers: request.headers } } : {};
  let response = NextResponse.next(requestOverride);
  if (isProtectedRoute && !user) {
    response = privateResources.some((route) => route.test(path))
      ? new NextResponse("Sign in to access this resource.", { status: 401, headers: { "X-Content-Type-Options": "nosniff" } })
      : NextResponse.rewrite(new URL("/unauthorized", request.url));
  } else if (isAuthRoute && user) {
    response = NextResponse.rewrite(new URL("/authorized", request.url), requestOverride);
  }

  for (const cookie of refreshedCookies) response.cookies.set(cookie);
  for (const name of ["Cache-Control", "Expires", "Pragma"]) {
    const value = refresh.headers.get(name);
    if (value) response.headers.set(name, value);
  }
  if (!response.headers.has("Cache-Control")) response.headers.set("Cache-Control", privateCache);
  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
