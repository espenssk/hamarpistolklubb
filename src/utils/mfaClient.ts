import { supabase } from "./supabase";

const base = import.meta.env.BASE_URL;
const MFA_PATH = `${base}innstillinger/`;
const DEFAULT_NEXT = `${base}marked/`;
const AUTH_URL_PARAMS = ["code", "sb_flow_id", "error", "error_code", "error_description"];

// PASSWORD_RECOVERY fires only once (when the reset link is exchanged), so the
// reset intent is kept in sessionStorage to survive the round trip to /innstillinger.
const RECOVERY_KEY = "hpk-password-recovery";
const RECOVERY_TTL_MS = 15 * 60 * 1000;

export function markPasswordRecovery() {
  try {
    sessionStorage.setItem(RECOVERY_KEY, String(Date.now()));
  } catch {}
}

export function clearPasswordRecovery() {
  try {
    sessionStorage.removeItem(RECOVERY_KEY);
  } catch {}
}

export function hasPendingPasswordRecovery(): boolean {
  try {
    const startedAt = Number(sessionStorage.getItem(RECOVERY_KEY));
    if (startedAt && Date.now() - startedAt < RECOVERY_TTL_MS) return true;
    sessionStorage.removeItem(RECOVERY_KEY);
  } catch {}
  return false;
}

function currentPathWithoutAuthParams(): string {
  const url = new URL(location.href);
  for (const key of AUTH_URL_PARAMS) url.searchParams.delete(key);
  return url.pathname + url.search;
}

/** Opens the shared two-factor page and returns to `next` (default: this page) afterwards. */
export function redirectToMfa(next: string = currentPathWithoutAuthParams()) {
  location.replace(`${MFA_PATH}?next=${encodeURIComponent(next)}`);
}

/** True when the user has a verified authenticator but has not entered a code this session. */
export async function mfaChallengePending(): Promise<boolean> {
  const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  return !error && data.nextLevel === "aal2" && data.currentLevel !== "aal2";
}

/**
 * Sends the user to /innstillinger when the session must be upgraded to aal2: anyone with a
 * verified authenticator who only signed in with a password, and every approved member
 * (including admins), who must use two-factor (private.is_approved_member() and
 * private.is_admin() require aal2). Pending members are not redirected. Returns true when
 * a redirect was started.
 */
export async function redirectIfMfaRequired(userId: string): Promise<boolean> {
  const { data: aal, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error || !aal || aal.currentLevel === "aal2") return false;

  let required = aal.nextLevel === "aal2";
  if (!required) {
    const { data: profile, error: profileError } = await supabase
      .from("profiles")
      .select("role, status")
      .eq("id", userId)
      .maybeSingle<{ role: string; status: string }>();
    // Fail closed: if the profile can't be read, let /innstillinger check it again.
    required = Boolean(profileError) || mustUseMfa(profile);
  }
  if (required) redirectToMfa();
  return required;
}

/** Approved members and admins must use two-factor; pending or rejected accounts may opt in. */
function mustUseMfa(profile: { role: string; status: string } | null | undefined): boolean {
  return profile?.role === "admin" || profile?.status === "approved";
}

/** Same-origin path under the site base only; anything else falls back to /marked/. */
function safeNext(): { href: string; explicit: boolean } {
  const raw = new URLSearchParams(location.search).get("next");
  if (raw) {
    try {
      const url = new URL(raw, location.origin);
      // Normalisation can turn e.g. "/.//evil.example" into the pathname "//evil.example",
      // so reject protocol-relative pathnames and return an absolute same-origin URL.
      if (
        url.origin === location.origin &&
        !url.pathname.startsWith("//") &&
        url.pathname.startsWith(base) &&
        !url.pathname.startsWith(MFA_PATH)
      ) {
        return { href: `${url.origin}${url.pathname}${url.search}`, explicit: true };
      }
    } catch {}
  }
  return { href: DEFAULT_NEXT, explicit: false };
}

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function readCode(form: HTMLFormElement): { input: HTMLInputElement; code: string | null } {
  const input = form.querySelector("input[name='code']") as HTMLInputElement;
  const code = input.value.replace(/\s+/g, "");
  return { input, code: /^\d{6}$/.test(code) ? code : null };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function initMfaPage() {
  const root = byId("mfa-app");
  if (!root || root.dataset.ready === "true") return;
  root.dataset.ready = "true";

  const alertEl = byId("mfa-alert");
  const views = {
    loading: byId("mfa-loading"),
    signedOut: byId("mfa-signed-out"),
    error: byId("mfa-error"),
    challenge: byId("mfa-challenge"),
    enroll: byId("mfa-enroll"),
    status: byId("mfa-status"),
  };
  const challengeForm = byId<HTMLFormElement>("mfa-challenge-form");
  const factorField = byId("mfa-factor-field");
  const factorSelect = byId<HTMLSelectElement>("mfa-factor");
  const enrollTitle = byId("mfa-enroll-title");
  const enrollIntro = byId("mfa-enroll-intro");
  const enrollStartBtn = byId<HTMLButtonElement>("mfa-enroll-start");
  const enrollActions = byId("mfa-enroll-actions");
  const enrollSkip = byId<HTMLAnchorElement>("mfa-enroll-skip");
  const enrollForm = byId<HTMLFormElement>("mfa-enroll-form");
  const enrollCancelBtn = byId<HTMLButtonElement>("mfa-enroll-cancel");
  const qrImg = byId<HTMLImageElement>("mfa-qr");
  const secretEl = byId("mfa-secret");
  const factorList = byId("mfa-factor-list");
  const adminNote = byId("mfa-admin-note");
  const addFactorBtn = byId<HTMLButtonElement>("mfa-add-factor");
  const unenrollBtn = byId<HTMLButtonElement>("mfa-unenroll");
  const continueLinks = root.querySelectorAll<HTMLAnchorElement>("[data-mfa-continue]");

  const next = safeNext();
  continueLinks.forEach((a) => (a.href = next.href));

  let pendingFactorId: string | null = null;
  let enrollMode: "required" | "optional" | "extra" = "optional";
  let mfaRequired = false;

  function show(view: keyof typeof views) {
    for (const [name, el] of Object.entries(views)) el.hidden = name !== view;
  }

  function showAlert(message: string, kind: "error" | "success" = "error") {
    alertEl.textContent = message;
    alertEl.dataset.kind = kind;
    alertEl.hidden = !message;
  }

  function markInvalid(input: HTMLInputElement, message: string) {
    input.setAttribute("aria-invalid", "true");
    input.focus();
    showAlert(message);
  }

  root.addEventListener("input", (e) => (e.target as HTMLElement).removeAttribute?.("aria-invalid"));

  async function finish(message: string, stay = false) {
    if (next.explicit && !stay) {
      location.replace(next.href);
      return;
    }
    await render();
    showAlert(message, "success");
  }

  function resetEnrollment() {
    pendingFactorId = null;
    enrollForm.reset();
    enrollForm.hidden = true;
    enrollActions.hidden = false;
    qrImg.removeAttribute("src");
    secretEl.textContent = "";
  }

  function showEnroll(mode: "required" | "optional" | "extra") {
    resetEnrollment();
    enrollMode = mode;
    enrollTitle.textContent = mode === "extra" ? "Legg til en ekstra app" : "Sett opp tofaktor";
    enrollIntro.textContent =
      mode === "required"
        ? "Tofaktor er påkrevd for medlemmer. Sett opp en autentiseringsapp på mobilen før du fortsetter."
        : mode === "extra"
          ? "En ekstra app (f.eks. på et nettbrett eller i en passordbehandler) er en reserve hvis du mister mobilen."
          : "Når kontoen din er godkjent, må du bruke tofaktor. Du kan sette det opp nå eller senere.";
    enrollSkip.hidden = mode === "required";
    enrollSkip.textContent = mode === "extra" ? "Avbryt" : "Ikke nå";
    if (mode === "extra") {
      enrollSkip.href = "#";
      enrollSkip.onclick = (e) => {
        e.preventDefault();
        void render();
      };
    } else {
      enrollSkip.href = next.href;
      enrollSkip.onclick = null;
    }
    show("enroll");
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
      supabase
        .from("profiles")
        .select("role, status")
        .eq("id", user.id)
        .maybeSingle<{ role: string; status: string }>(),
    ]);
    // An unreadable profile must never be treated as "optional": that would skip the
    // member rules (required setup, no turning two-factor off).
    if (aalRes.error || factorsRes.error || profileRes.error) {
      const failure = aalRes.error ?? factorsRes.error ?? profileRes.error;
      showAlert(`Kunne ikke hente tofaktor-status (${failure?.message}).`);
      show("error");
      return;
    }

    mfaRequired = mustUseMfa(profileRes.data);
    const verified = factorsRes.data.totp.filter((f) => f.status === "verified");

    if (verified.length === 0) {
      showEnroll(mfaRequired ? "required" : "optional");
      return;
    }

    if (aalRes.data.currentLevel !== "aal2") {
      factorSelect.replaceChildren();
      verified.forEach((f, i) => {
        const opt = document.createElement("option");
        opt.value = f.id;
        opt.textContent = f.friendly_name || `Autentiseringsapp ${i + 1}`;
        factorSelect.append(opt);
      });
      factorField.hidden = verified.length < 2;
      challengeForm.reset();
      show("challenge");
      (challengeForm.querySelector("input[name='code']") as HTMLInputElement).focus();
      return;
    }

    factorList.replaceChildren();
    verified.forEach((f, i) => {
      const li = document.createElement("li");
      li.textContent = f.friendly_name || `Autentiseringsapp ${i + 1}`;
      factorList.append(li);
    });
    adminNote.hidden = !mfaRequired;
    unenrollBtn.hidden = mfaRequired;
    show("status");
  }

  challengeForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    showAlert("");
    const { input, code } = readCode(challengeForm);
    if (!code) {
      markInvalid(input, "Koden består av 6 sifre.");
      return;
    }
    const factorId = factorSelect.value;
    const btn = challengeForm.querySelector("button[type='submit']") as HTMLButtonElement;
    btn.disabled = true;
    try {
      const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
      if (error) {
        markInvalid(input, "Koden stemte ikke eller er utløpt. Prøv den neste koden fra appen.");
        return;
      }
      await finish("Innloggingen er bekreftet.");
    } catch (err) {
      showAlert(`Nettverksfeil: ${errorText(err)}`);
    } finally {
      btn.disabled = false;
    }
  });

  enrollStartBtn.addEventListener("click", async () => {
    showAlert("");
    enrollStartBtn.disabled = true;
    try {
      // Abandoned attempts leave unverified factors behind; clear them so enroll() starts fresh.
      const { data: listed } = await supabase.auth.mfa.listFactors();
      for (const f of listed?.all ?? []) {
        if (f.factor_type === "totp" && f.status === "unverified") {
          await supabase.auth.mfa.unenroll({ factorId: f.id });
        }
      }
      // friendly_name must be unique per user, so add a random suffix for extra apps.
      const stamp = new Date().toLocaleDateString("nb-NO");
      const suffix = crypto.randomUUID().slice(0, 4);
      const { data, error } = await supabase.auth.mfa.enroll({
        factorType: "totp",
        friendlyName: `Hamar PK (${stamp}, ${suffix})`,
        issuer: "Hamar Pistolklubb",
      });
      if (error || !data) {
        showAlert(`Kunne ikke starte oppsettet: ${error?.message ?? "ukjent feil"}`);
        return;
      }
      pendingFactorId = data.id;
      // supabase-js already returns qr_code as an SVG data URL.
      qrImg.src = data.totp.qr_code;
      secretEl.textContent = data.totp.secret;
      enrollActions.hidden = true;
      enrollForm.hidden = false;
      (enrollForm.querySelector("input[name='code']") as HTMLInputElement).focus();
    } catch (err) {
      showAlert(`Nettverksfeil: ${errorText(err)}`);
    } finally {
      enrollStartBtn.disabled = false;
    }
  });

  enrollCancelBtn.addEventListener("click", async () => {
    const factorId = pendingFactorId;
    resetEnrollment();
    showAlert("");
    if (factorId) await supabase.auth.mfa.unenroll({ factorId });
  });

  enrollForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    showAlert("");
    const { input, code } = readCode(enrollForm);
    if (!code) {
      markInvalid(input, "Koden består av 6 sifre.");
      return;
    }
    if (!pendingFactorId) {
      resetEnrollment();
      return;
    }
    const btn = enrollForm.querySelector("button[type='submit']") as HTMLButtonElement;
    btn.disabled = true;
    try {
      const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: pendingFactorId, code });
      if (error) {
        markInvalid(input, "Koden stemte ikke. Sjekk at klokka på mobilen er riktig og prøv neste kode.");
        return;
      }
      pendingFactorId = null;
      await finish(enrollMode === "extra" ? "Den ekstra appen er lagt til." : "Tofaktor er aktivert.", enrollMode === "extra");
    } catch (err) {
      showAlert(`Nettverksfeil: ${errorText(err)}`);
    } finally {
      btn.disabled = false;
    }
  });

  addFactorBtn.addEventListener("click", () => {
    showAlert("");
    showEnroll("extra");
  });

  byId<HTMLButtonElement>("mfa-retry").addEventListener("click", () => void render());

  unenrollBtn.addEventListener("click", async () => {
    if (mfaRequired) return;
    if (!window.confirm("Slå av tofaktor? Du logger da inn med bare passord.")) return;
    unenrollBtn.disabled = true;
    try {
      const { data, error: listError } = await supabase.auth.mfa.listFactors();
      let failure = listError?.message ?? null;
      for (const f of data?.all ?? []) {
        const { error } = await supabase.auth.mfa.unenroll({ factorId: f.id });
        failure ??= error?.message ?? null;
      }
      // Drop the aal2 claim right away instead of waiting for the next token refresh.
      await supabase.auth.refreshSession();
      await render();
      showAlert(failure ? `Kunne ikke slå av tofaktor: ${failure}` : "Tofaktor er slått av.", failure ? "error" : "success");
    } finally {
      unenrollBtn.disabled = false;
    }
  });

  root.querySelectorAll<HTMLButtonElement>("[data-mfa-signout]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await supabase.auth.signOut();
      clearPasswordRecovery();
      location.replace(DEFAULT_NEXT);
    });
  });

  void render();
}
