"use client";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useRef,
} from "react";
import { createSupabaseClient } from "@/supabase/client";
import { Session, User } from "@supabase/supabase-js";
import { notifyWarehouseContextChange } from "@/lib/warehouse-browser-state";

/**
 * Session Provider - Manages user authentication state across the application
 *
 * Features:
 * - Provides current user and session data
 * - Handles session refresh functionality
 * - Listens for auth state changes (login/logout)
 * - Works with Supabase Auth
 */

type SessionContextType = {
  user: User | null;
  session: Session | null;
  refreshSession: () => Promise<void>;
};

const sessionContext = createContext<SessionContextType>({
  user: null,
  session: null,
  refreshSession: async () => {},
});

export function SessionProvider({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const previousIdentity = useRef<string | null | undefined>(undefined);
  const supabase = createSupabaseClient();

  const refreshSession = useCallback(async () => {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    setSession(session);
    const {
      data: { user },
    } = await supabase.auth.getUser();
    setUser(user);
  }, [supabase]);

  useEffect(() => {
    refreshSession();

    const { data: listener } = supabase.auth.onAuthStateChange(
      (event, session) => {
        const identity = session?.user.id ?? null;
        if (event === "SIGNED_OUT" || (previousIdentity.current !== undefined && previousIdentity.current !== identity)) {
          notifyWarehouseContextChange();
        }
        previousIdentity.current = identity;
        setSession(session);
        setUser(session?.user ?? null);
      },
    );

    return () => {
      listener.subscription.unsubscribe();
    };
  }, [supabase, refreshSession]);

  return (
    <sessionContext.Provider value={{ user, session, refreshSession }}>
      {children}
    </sessionContext.Provider>
  );
}

export const useSession = () => {
  const context = useContext(sessionContext);
  if (context === undefined) {
    throw new Error("useSupabase must be used within a SupabaseProvider");
  }
  return context;
};
