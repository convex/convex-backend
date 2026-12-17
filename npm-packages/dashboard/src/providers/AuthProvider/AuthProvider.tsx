import React, {
  useState,
  useEffect,
  useCallback,
  ReactNode,
  useMemo,
} from "react";
import { WorkOSSession } from "server/workos";
import { loginErrorPath } from "lib/loginError";
import { User } from "@workos-inc/node";
import { AuthContext, AuthContextType } from "./AuthContext";

interface AuthProviderProps {
  children: ReactNode;
  initialUser?: WorkOSSession["user"];
}

export function AuthProvider({ children, initialUser }: AuthProviderProps) {
  const [session, setSession] = useState<WorkOSSession | null>(
    initialUser ? { user: initialUser } : null,
  );
  const [isLoading, setIsLoading] = useState(!initialUser);
  const [error, setError] = useState<Error | null>(null);

  const fetchSession = useCallback(async () => {
    let redirecting = false;
    try {
      setError(null);
      const response = await fetch("/api/auth/session");

      if (response.ok) {
        const sessionData = await response.json();
        setSession(sessionData);
      } else if (response.status === 401) {
        setSession(null);
      } else if (
        response.status === 503 &&
        window.location.pathname !== "/login-error"
      ) {
        redirecting = true;
        window.location.assign(
          loginErrorPath(
            window.location.pathname + window.location.search,
            "auth_service_unavailable",
          ),
        );
        return;
      } else {
        throw new Error("Failed to fetch session");
      }
    } catch (err) {
      setError(err as Error);
      setSession(null);
    } finally {
      if (!redirecting) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void fetchSession();
  }, [fetchSession]);

  const user: User | null = useMemo(
    () => (session ? (session.user as User) : null),
    [session],
  );

  const value: AuthContextType = useMemo(
    () => ({
      user,
      isAuthenticated: !!session,
      isLoading,
      error,
    }),
    [user, session, isLoading, error],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
