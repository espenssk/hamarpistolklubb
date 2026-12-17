import { withSupabase } from "npm:@supabase/server@^1";

// Deletes a member's listing images when their account is deleted. Called by the
// profiles_cleanup_images trigger (supabase/account-deletion.sql) through pg_net.
//
// Deployed with verify_jwt off: anyone may call it, so it only ever acts on accounts
// that no longer exist. Images of existing members are never touched.

const BUCKET = "marked-images";
const PAGE = 100;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default {
  fetch: withSupabase({ auth: "none" }, async (req, ctx) => {
    if (req.method !== "POST") {
      return Response.json({ error: "Kun POST er tillatt." }, { status: 405 });
    }

    let userId: unknown;
    try {
      ({ user_id: userId } = await req.json());
    } catch {
      return Response.json({ error: "Ugyldig forespørsel." }, { status: 400 });
    }
    if (typeof userId !== "string" || !UUID_RE.test(userId)) {
      return Response.json({ error: "Ugyldig bruker-ID." }, { status: 400 });
    }

    const { data, error } = await ctx.supabaseAdmin.auth.admin.getUserById(userId);
    if (data?.user) {
      return Response.json({ error: "Brukeren finnes fortsatt." }, { status: 409 });
    }
    if (error && error.status !== 404) {
      console.error("user lookup failed", error.status, error.message);
      return Response.json({ error: "Kunne ikke sjekke brukeren." }, { status: 500 });
    }

    let removed = 0;
    for (;;) {
      const { data: files, error: listErr } = await ctx.supabaseAdmin.storage
        .from(BUCKET)
        .list(userId, { limit: PAGE });
      if (listErr) {
        console.error("list failed", listErr.message);
        return Response.json({ error: "Kunne ikke liste bildene." }, { status: 500 });
      }
      // Folder placeholders have no id; only real files are removed.
      const paths = (files ?? []).filter((f) => f.id).map((f) => `${userId}/${f.name}`);
      if (paths.length === 0) break;
      const { error: rmErr } = await ctx.supabaseAdmin.storage.from(BUCKET).remove(paths);
      if (rmErr) {
        console.error("remove failed", rmErr.message);
        return Response.json({ error: "Kunne ikke slette bildene." }, { status: 500 });
      }
      removed += paths.length;
      if (paths.length < PAGE) break;
    }

    return Response.json({ removed }, { status: 200 });
  }),
};
