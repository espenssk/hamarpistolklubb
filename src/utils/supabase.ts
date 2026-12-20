import { createClient } from "@supabase/supabase-js";

export const SUPABASE_URL =
  import.meta.env.PUBLIC_SUPABASE_URL ||
  "https://hrberuwikxvcfvzhvthg.supabase.co";

// Public client key (publishable / anon) - safe in browser bundles; all access
// is enforced server-side by PostgreSQL Row-Level Security (RLS).
export const SUPABASE_PUBLISHABLE_KEY =
  import.meta.env.PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
  "sb_publishable_EyHGBW-qm60Vr27BqXWRJg_LVPLQHUn";

export const LISTING_BUCKET = "marked-images";
export const BOARD_DOCS_BUCKET = "styredokumenter";

export type ProfileStatus = "pending" | "approved" | "rejected";
export type ProfileRole = "member" | "admin";

export interface Profile {
  id: string;
  email: string;
  full_name: string;
  phone: string | null;
  status: ProfileStatus;
  role: ProfileRole;
  created_at: string;
}

export type ListingType = "selges" | "onskes_kjopt" | "gis_bort";

export interface Listing {
  id: string;
  user_id: string;
  type: ListingType;
  category: string;
  title: string;
  price: number | null;
  description: string;
  images: string[];
  sold: boolean;
  created_at: string;
  profiles?: Pick<Profile, "full_name" | "email" | "phone"> | null;
}

export type ForumCategory = "generelt" | "arrangementer";

export interface ForumThread {
  id: string;
  /** null when the author's account has been deleted (shown as «Tidligere medlem»). */
  user_id: string | null;
  author_name: string;
  category: ForumCategory;
  title: string;
  body: string;
  event_starts_at: string | null;
  event_location: string | null;
  pinned: boolean;
  locked: boolean;
  reply_count: number;
  last_activity_at: string;
  created_at: string;
  updated_at: string;
}

export interface ForumReply {
  id: string;
  thread_id: string;
  parent_id: string | null;
  /** null when the author's account has been deleted (shown as «Tidligere medlem»). */
  user_id: string | null;
  author_name: string;
  body: string;
  created_at: string;
  updated_at: string;
}

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    // PKCE: email links carry a one-time ?code= that only the browser which
    // requested the link can redeem; token-bearing #access_token links are rejected.
    flowType: "pkce",
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});
