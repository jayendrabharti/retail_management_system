import "server-only";

export function isolatedFixturesEnabled(env: NodeJS.ProcessEnv = process.env) {
  if ((env.SEED_DEPLOYMENT_ENV && env.SEED_DEPLOYMENT_ENV !== "local")
      || env.NEXT_PUBLIC_SUPABASE_URL !== "http://127.0.0.1:55431") return false;
  return [env.DATABASE_URL, env.DIRECT_URL].every((value) => {
    try {
      const url = new URL(value ?? "");
      return url.protocol === "postgresql:" && url.host === "127.0.0.1:55439"
        && url.username === "seed_workspace" && !!url.password && url.pathname === "/seed_enhancement"
        && url.search === "?schema=public" && !url.hash;
    } catch { return false; }
  });
}
