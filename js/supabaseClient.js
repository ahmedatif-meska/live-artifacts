/* ============================================================
   SUPABASE CLIENT
   The publishable key is meant to ship in client source. Row Level
   Security in Postgres is the actual boundary, not this string.
   ============================================================ */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

export const SUPABASE_URL = 'https://tjmherebmsxrdtwaqnlw.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_YouVZxKnXKCTL2fX-MnR9A_khNx6H9H';

/** Gets the admin role automatically on sign-up (see the handle_new_user trigger). */
export const ADMIN_EMAIL = 'ahmedatif@meska.ai';

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    storageKey: 'flowlane:auth'
  },
  realtime: { params: { eventsPerSecond: 20 } }
});
