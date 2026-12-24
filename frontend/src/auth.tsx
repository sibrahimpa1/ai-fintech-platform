import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api, getToken, post, setToken, type User } from "./api";
import { setServerNow } from "./format";

export interface DemoUser { email: string; name: string; role: string; password: string }

interface AuthState {
  user: User | null;
  ready: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
  can: (permission: string) => boolean;
}
const AuthContext = createContext<AuthState>(null as unknown as AuthState);

async function me() {
  const user = await api<User>("/api/auth/me");
  setServerNow(user.now);
  return user;
}

// The demo opens signed in, as someone with cases to sign.
if (__DEMO__ && !getToken()) setToken("theo.approver@ledgerline.example");

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(!getToken());
  useEffect(() => {
    if (!getToken()) return;
    me().then(setUser).catch(() => setToken(null)).finally(() => setReady(true));
  }, []);
  const login = async (email: string, password: string) => {
    const res = await post<{ access_token: string }>("/api/auth/login", { email, password });
    setToken(res.access_token);
    setUser(await me());
  };
  const logout = () => {
    setToken(null);
    setUser(null);
  };
  const can = (p: string) => !!user?.permissions.includes(p);
  return <AuthContext.Provider value={{ user, ready, login, logout, can }}>{children}</AuthContext.Provider>;
}
export const useAuth = () => useContext(AuthContext);
