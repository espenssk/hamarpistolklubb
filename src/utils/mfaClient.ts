import { supabase } from "./supabase";

const base = import.meta.env.BASE_URL;
const mfaPath = `${base}mfa/`;

/**
 * Sends the user to the MFA page when their session must be upgraded to aal2:
 * a member with a verified factor who only signed in with a password, or an
 * admin (admins always need MFA). Returns true when a redirect was started.
 */
export async function redirectIfMfaRequired(userId: string): Promise<boolean> {
  const { data: aal, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error || !aal || aal.currentLevel === "aal2") return false;

  let required = aal.nextLevel === "aal2";
  if (!required) {
    const { data: profile } = await supabase
      .from("profiles")
      .select("role")
      .eq("id", userId)
      .maybeSingle<{ role: string }>();
    required = profile?.role === "admin";
  }
  if (required) {
    location.replace(`${mfaPath}?next=${encodeURIComponent(location.pathname + location.search)}`);
  }
  return required;
}

function safeNext(): string | null {
  const next = new URLSearchParams(location.search).get("next");
  // Only same-site paths; reject protocol-relative URLs such as //example.com.
  return next && next.startsWith(base) && !/^\/[/\\]/.test(next) ? next : null;
}

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

async function verifyCode(factorId: string, code: string): Promise<string | null> {
  const { data: challenge, error: challengeError } = await supabase.auth.mfa.challenge({ factorId });
  if (challengeError || !challenge) return challengeError?.message ?? "Kunne ikke starte verifiseringen.";
  const { error } = await supabase.auth.mfa.verify({ factorId, challengeId: challenge.id, code });
  return error ? "Koden stemmer ikke. Prøv igjen med den nyeste koden fra appen." : null;
}

export function initMfaPage() {
  const root = byId("mfa-app");
  if (!root || root.dataset.ready === "true") return;
  root.dataset.ready = "true";

  const alertEl = byId<HTMLParagraphElement>("mfa-alert");
  const sections = {
    loading: byId("mfa-loading"),
    signedOut: byId("mfa-signed-out"),
    challenge: byId("mfa-challenge"),
    enroll: byId("mfa-enroll"),
    status: byId("mfa-status"),
  };
  const challengeForm = byId<HTMLFormElement>("mfa-challenge-form");
  const enrollForm = byId<HTMLFormElement>("mfa-enroll-form");
  const startBtn = byId<HTMLButtonElement>("mfa-start");
  const setup = byId("mfa-setup");
  const qrImg = byId<HTMLImageElement>("mfa-qr");
  const secretEl = byId("mfa-secret");
  const adminNote = byId("mfa-admin-note");
  const unenrollBtn = byId<HTMLButtonElement>("mfa-unenroll");

  let verifiedFactorId: string | null = null;
  let pendingFactorId: string | null = null;

  function show(view: keyof typeof sections) {
    for (const [name, el] of Object.entries(sections)) el.hidden = name !== view;
  }

  function showAlert(message: string, kind: "error" | "success" = "error") {
    alertEl.textContent = message;
    alertEl.dataset.kind = kind;
    alertEl.hidden = !message;
  }

  async function finish() {
    const next = safeNext();
    if (next) {
      location.replace(next);
      return;
    }
    await render();
    showAlert("Tofaktor er bekreftet.", "success");
  }

  async function render() {
    show("loading");
    showAlert("");
    const { data: sessionData } = await supabase.auth.getSession();
    const user = sessionData.session?.user;
    if (!user) {
      show("signedOut");
      return;
    }

    const [aalRes, factorsRes, profileRes] = await Promise.all([
      supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
      supabase.auth.mfa.listFactors(),
      supabase.from("profiles").select("role").eq("id", user.id).maybeSingle<{ role: string }>(),
    ]);
    if (aalRes.error || factorsRes.error) {
      showAlert(`Kunne ikke hente tofaktor-status (${(aalRes.error ?? factorsRes.error)?.message}).`);
      show("status");
      return;
    }

    const isAdmin = profileRes.data?.role === "admin";
    const verified = factorsRes.data.totp.find((factor) => factor.status === "verified");
    verifiedFactorId = verified?.id ?? null;

    if (aalRes.data.currentLevel === "aal2") {
      adminNote.hidden = !isAdmin;
      unenrollBtn.hidden = isAdmin || !verified;
      show("status");
    } else if (verified) {
      show("challenge");
    } else {
      byId("mfa-enroll-intro").textContent = isAdmin
        ? "Administratorer må bruke tofaktor for å få tilgang til medlemssidene. Sett opp appen før du fortsetter."
        : "Tofaktor er valgfritt. Med tofaktor må du også skrive inn en kode fra appen når du logger inn.";
      setup.hidden = true;
      startBtn.hidden = false;
      show("enroll");
    }
  }

  challengeForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!verifiedFactorId) return;
    const code = (challengeForm.elements.namedItem("code") as HTMLInputElement).value.trim();
    const error = await verifyCode(verifiedFactorId, code);
    if (error) {
      showAlert(error);
      return;
    }
    challengeForm.reset();
    await finish();
  });

  startBtn.addEventListener("click", async () => {
    startBtn.disabled = true;
    // Drop abandoned, unverified enrollments so they don't pile up.
    const { data: listed } = await supabase.auth.mfa.listFactors();
    for (const factor of listed?.all ?? []) {
      if (factor.factor_type === "totp" && factor.status === "unverified") {
        await supabase.auth.mfa.unenroll({ factorId: factor.id });
      }
    }
    // friendlyName must be unique per user; an empty name collides with leftovers.
    const { data, error } = await supabase.auth.mfa.enroll({
      factorType: "totp",
      friendlyName: `tofaktor-${Date.now()}`,
    });
    startBtn.disabled = false;
    if (error || !data) {
      showAlert(`Kunne ikke starte oppsett (${error?.message ?? "ukjent feil"}).`);
      return;
    }
    pendingFactorId = data.id;
    // qr_code is already a data URL (SVG); only wrap raw SVG markup.
    const qr = data.totp.qr_code;
    qrImg.src = qr.startsWith("data:") ? qr : `data:image/svg+xml;utf-8,${encodeURIComponent(qr)}`;
    secretEl.textContent = data.totp.secret;
    setup.hidden = false;
    startBtn.hidden = true;
  });

  enrollForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!pendingFactorId) return;
    const code = (enrollForm.elements.namedItem("code") as HTMLInputElement).value.trim();
    const error = await verifyCode(pendingFactorId, code);
    if (error) {
      showAlert(error);
      return;
    }
    enrollForm.reset();
    pendingFactorId = null;
    await finish();
  });

  unenrollBtn.addEventListener("click", async () => {
    if (!confirm("Fjerne tofaktor fra kontoen din? Du logger da bare inn med passord.")) return;
    unenrollBtn.disabled = true;
    const { data, error: listError } = await supabase.auth.mfa.listFactors();
    let unenrollError = listError?.message ?? null;
    for (const factor of data?.totp ?? []) {
      const { error } = await supabase.auth.mfa.unenroll({ factorId: factor.id });
      unenrollError ??= error?.message ?? null;
    }
    await supabase.auth.refreshSession();
    unenrollBtn.disabled = false;
    await render();
    if (unenrollError) showAlert(`Kunne ikke fjerne tofaktor (${unenrollError}).`);
  });

  void render();
}
