import { FunctionsHttpError } from "@supabase/supabase-js";
import {
  supabase,
  LISTING_BUCKET,
  type Listing,
  type ListingType,
  type Profile,
} from "./supabase";
import {
  compressImageForUpload,
  hasValidImageSignature,
  MAX_IMAGES_PER_POST,
} from "./imageUpload";
import {
  clearPasswordRecovery,
  hasPendingPasswordRecovery,
  markPasswordRecovery,
  mfaChallengePending,
  redirectIfMfaRequired,
  redirectToMfa,
} from "./mfaClient";
import { loadTurnstileApi, TURNSTILE_SITE_KEY } from "./turnstile";

interface PendingImage {
  id: string;
  file: File;
  previewUrl: string;
}

const TYPE_LABELS: Record<ListingType, string> = {
  selges: "Selges",
  onskes_kjopt: "Ønskes kjøpt",
  gis_bort: "Gis bort",
};

const nokFormatter = new Intl.NumberFormat("nb-NO");

function formatPrice(listing: Listing): string {
  if (listing.type === "gis_bort") return "Gis bort";
  if (listing.price === null || listing.price === undefined) {
    return listing.type === "onskes_kjopt" ? "Ønskes kjøpt" : "Pris avtales";
  }
  return `kr ${nokFormatter.format(listing.price)}`;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString("nb-NO", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  } catch {
    return "";
  }
}

// Mirrors the Supabase Auth password policy (min. 12 characters, letters and digits).
const PASSWORD_RULE = "Passordet må ha minst 12 tegn og inneholde både bokstaver (a–z) og tall.";

function passwordProblem(password: string): string | null {
  if (password.length > 72) return "Passordet kan være maks 72 tegn.";
  if (password.length < 12 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) return PASSWORD_RULE;
  return null;
}

export function initMarkedPage() {
  const root = document.getElementById("marked-app");
  if (!root || root.dataset.ready === "true") return;
  root.dataset.ready = "true";

  // Views
  const loadingView = document.getElementById("mk-loading")!;
  const authView = document.getElementById("mk-auth")!;
  const recoveryView = document.getElementById("mk-recovery")!;
  const pendingView = document.getElementById("mk-pending")!;
  const boardView = document.getElementById("mk-board")!;
  const globalAlert = document.getElementById("mk-alert")!;

  // Auth elements
  const authTabs = root.querySelectorAll<HTMLButtonElement>("[data-auth-tab]");
  const loginForm = document.getElementById("mk-login-form") as HTMLFormElement;
  const registerForm = document.getElementById("mk-register-form") as HTMLFormElement;
  const forgotBtn = document.getElementById("mk-forgot-btn") as HTMLButtonElement;
  const recoveryForm = document.getElementById("mk-recovery-form") as HTMLFormElement;
  const authMsg = document.getElementById("mk-auth-msg")!;

  // Pending elements
  const pendingTitle = document.getElementById("mk-pending-title")!;
  const pendingText = document.getElementById("mk-pending-text")!;
  const pendingEmail = document.getElementById("mk-pending-email")!;
  const refreshStatusBtn = document.getElementById("mk-refresh-status") as HTMLButtonElement;

  // Member header & Admin panel
  const userSummary = document.getElementById("mk-user-summary")!;
  const adminPanel = document.getElementById("mk-admin-panel")!;
  const adminBadge = document.getElementById("mk-admin-count")!;
  const adminBody = document.getElementById("mk-admin-body")!;
  const adminToggleBtn = document.getElementById("mk-admin-toggle") as HTMLButtonElement;
  const adminShowAllCheckbox = document.getElementById("mk-admin-show-all") as HTMLInputElement;
  const adminUsersList = document.getElementById("mk-admin-users")!;

  // Create listing modal/drawer
  const newPostBtn = document.getElementById("mk-new-btn") as HTMLButtonElement;
  const composerModal = document.getElementById("mk-composer-modal")!;
  const composerForm = document.getElementById("mk-composer-form") as HTMLFormElement;
  const composerType = document.getElementById("mk-post-type") as HTMLSelectElement;
  const priceGroup = document.getElementById("mk-price-group")!;
  const priceInput = document.getElementById("mk-post-price") as HTMLInputElement;
  const photoInput = document.getElementById("mk-photo-input") as HTMLInputElement;
  const photoPreviews = document.getElementById("mk-photo-previews")!;
  const photoCountLabel = document.getElementById("mk-photo-count")!;
  const composerMsg = document.getElementById("mk-composer-msg")!;
  const submitPostBtn = document.getElementById("mk-submit-post") as HTMLButtonElement;

  // Filters & feed
  const typeFilterBtns = root.querySelectorAll<HTMLButtonElement>("[data-filter-type]");
  const categorySelect = document.getElementById("mk-filter-category") as HTMLSelectElement;
  const searchInput = document.getElementById("mk-filter-search") as HTMLInputElement;
  const hideSoldCheckbox = document.getElementById("mk-hide-sold") as HTMLInputElement;
  const listingsGrid = document.getElementById("mk-listings-grid")!;
  const listingsEmpty = document.getElementById("mk-listings-empty")!;

  // Listing detail dialog
  const detailModal = document.getElementById("mk-detail-modal")!;
  const detailBody = document.getElementById("mk-detail-body")!;
  const detailCloseBtn = detailModal.querySelector<HTMLButtonElement>(".mk-icon-close")!;

  // Lightbox
  const lightbox = document.getElementById("mk-lightbox")!;
  const lightboxImg = document.getElementById("mk-lightbox-img") as HTMLImageElement;
  const lightboxCounter = document.getElementById("mk-lightbox-counter")!;
  const lightboxPrev = document.getElementById("mk-lightbox-prev") as HTMLButtonElement;
  const lightboxNext = document.getElementById("mk-lightbox-next") as HTMLButtonElement;

  // State
  let currentUserId: string | null = null;
  let currentProfile: Profile | null = null;
  let allListings: Listing[] = [];
  let signedUrlMap = new Map<string, string>();
  let allProfiles: Profile[] = [];
  let selectedFiles: PendingImage[] = [];
  let activeTypeFilter = "alle";
  let lightboxUrls: string[] = [];
  let lightboxIndex = 0;
  let detailListingId: string | null = null;
  // Admin tools only unlock on an MFA-verified (aal2) session; private.is_admin() enforces the same rule.
  let adminActive = false;
  // A password reset may continue here after the code was entered on /innstillinger.
  let recoveryPending = hasPendingPasswordRecovery();

  // Cloudflare Turnstile state
  let activeAuthTab: "login" | "register" = !registerForm.hidden ? "register" : "login";
  let turnstileWidgetId: string | null = null;
  let captchaToken = "";
  let turnstileLoadedOk = false;

  async function mountTurnstileForActiveTab() {
    if (authView.hidden || !document.body.contains(root)) return;
    const slotId = activeAuthTab === "register" ? "mk-register-turnstile" : "mk-login-turnstile";
    const slot = document.getElementById(slotId);
    if (!slot) return;

    const api = await loadTurnstileApi();
    if (!api || !document.body.contains(slot)) return;
    turnstileLoadedOk = true;

    if (turnstileWidgetId) {
      try {
        api.remove(turnstileWidgetId);
      } catch {}
      turnstileWidgetId = null;
    }
    captchaToken = "";
    slot.replaceChildren();

    turnstileWidgetId = api.render(slot, {
      sitekey: TURNSTILE_SITE_KEY,
      theme: "light",
      callback: (token) => {
        captchaToken = token;
      },
      "expired-callback": () => {
        captchaToken = "";
      },
      "error-callback": () => {
        captchaToken = "";
        turnstileLoadedOk = false;
      },
    });
  }

  function resetTurnstile() {
    captchaToken = "";
    if (turnstileWidgetId && window.turnstile) {
      try {
        window.turnstile.reset(turnstileWidgetId);
      } catch {}
    }
  }

  function showAlert(message: string, kind: "info" | "error" | "success" = "info") {
    globalAlert.textContent = message;
    globalAlert.dataset.kind = kind;
    globalAlert.hidden = !message;
  }

  function showAuthMsg(message: string, kind: "info" | "error" | "success" = "info") {
    authMsg.textContent = message;
    authMsg.dataset.kind = kind;
    authMsg.hidden = !message;
  }

  function setOnlyView(view: "loading" | "auth" | "recovery" | "pending" | "board") {
    loadingView.hidden = view !== "loading";
    authView.hidden = view !== "auth";
    recoveryView.hidden = view !== "recovery";
    pendingView.hidden = view !== "pending";
    boardView.hidden = view !== "board";
    if (view === "auth") {
      mountTurnstileForActiveTab();
    }
  }

  // ---------- Auth tab switching ----------
  function setAuthTab(tab: "login" | "register") {
    activeAuthTab = tab;
    authTabs.forEach((btn) => {
      const active = btn.dataset.authTab === tab;
      btn.setAttribute("aria-selected", String(active));
      btn.classList.toggle("is-active", active);
    });
    loginForm.hidden = tab !== "login";
    registerForm.hidden = tab !== "register";
    showAuthMsg("");
    mountTurnstileForActiveTab();
  }

  authTabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      setAuthTab(btn.dataset.authTab === "register" ? "register" : "login");
    });
  });

  const CONTROL_OR_BIDI_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
  const MULTILINE_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

  function sanitizeSingleLine(raw: string, maxLen: number): string {
    return raw.replace(CONTROL_OR_BIDI_RE, "").replace(/\s+/g, " ").trim().slice(0, maxLen);
  }

  function sanitizeMultiline(raw: string, maxLen: number): string {
    return raw.replace(/\r\n?/g, "\n").replace(MULTILINE_CONTROL_RE, "").trim().slice(0, maxLen);
  }

  function isValidEmail(email: string): boolean {
    if (!email || email.length > 254 || CONTROL_OR_BIDI_RE.test(email) || email.includes(" ") || email.split("@").length !== 2) {
      return false;
    }
    const [local, domain] = email.split("@");
    return Boolean(local && domain && domain.includes(".") && !domain.startsWith(".") && !domain.endsWith("."));
  }

  function isValidPhone(phone: string): boolean {
    if (!phone) return true;
    if (phone.length > 25 || !/^[0-9+ ()\-]+$/.test(phone)) return false;
    const digits = phone.replace(/\D/g, "");
    return digits.length >= 5 && digits.length <= 15;
  }

  function clearInvalidInputs(form: HTMLFormElement) {
    form.querySelectorAll("[aria-invalid='true']").forEach((el) => el.removeAttribute("aria-invalid"));
  }

  root.addEventListener("input", (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.getAttribute("aria-invalid") === "true") {
      target.removeAttribute("aria-invalid");
    }
  });

  function markInvalid(input: HTMLElement | null, message: string) {
    if (input) {
      input.setAttribute("aria-invalid", "true");
      input.focus();
    }
    showAuthMsg(message, "error");
    authMsg.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  // ---------- Sign in / Register / Reset / Sign out ----------
  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearInvalidInputs(loginForm);
    showAuthMsg("");
    const emailInput = loginForm.querySelector("input[name='email']") as HTMLInputElement;
    const passwordInput = loginForm.querySelector("input[name='password']") as HTMLInputElement;
    const email = sanitizeSingleLine(emailInput.value, 254).toLowerCase();
    const password = passwordInput.value;

    if (!isValidEmail(email)) {
      markInvalid(emailInput, `Ugyldig e-postadresse («${email || "tom"}»). Sjekk at det ikke er skrivefeil.`);
      return;
    }
    if (!password || password.length > 72) {
      markInvalid(passwordInput, !password ? "Skriv inn passordet ditt." : "Passordet kan være maks 72 tegn.");
      return;
    }
    if (turnstileLoadedOk && !captchaToken) {
      showAuthMsg("Vent et øyeblikk eller kryss av sikkerhetssjekken (Turnstile) før du logger inn.", "error");
      return;
    }

    const btn = loginForm.querySelector("button[type='submit']") as HTMLButtonElement;
    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Logger inn…";
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
        options: captchaToken ? { captchaToken } : undefined,
      });
      if (error) {
        showAuthMsg(
          error.message.includes("Email not confirmed")
            ? "E-posten din er ikke bekreftet ennå. Sjekk innboksen (og søppelpost) for bekreftelseslenken."
            : error.message.toLowerCase().includes("captcha")
              ? "Sikkerhetssjekken (Captcha) må fullføres på nytt. Prøv igjen."
              : "Feil e-post eller passord.",
          "error"
        );
        return;
      }
      loginForm.reset();
      await refreshSessionAndRender();
    } catch (err) {
      showAuthMsg(`Nettverksfeil ved innlogging: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      resetTurnstile();
      btn.disabled = false;
      btn.textContent = origText;
    }
  });

  registerForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearInvalidInputs(registerForm);
    showAuthMsg("");
    const nameInput = registerForm.querySelector("input[name='full_name']") as HTMLInputElement;
    const emailInput = registerForm.querySelector("input[name='email']") as HTMLInputElement;
    const phoneInput = registerForm.querySelector("input[name='phone']") as HTMLInputElement;
    const passwordInput = registerForm.querySelector("input[name='password']") as HTMLInputElement;

    const full_name = sanitizeSingleLine(nameInput.value, 80);
    const email = sanitizeSingleLine(emailInput.value, 254).toLowerCase();
    const phone = sanitizeSingleLine(phoneInput.value, 25);
    const password = passwordInput.value;

    if (full_name.length < 2) {
      markInvalid(nameInput, "Skriv inn fullt navn (minst 2 tegn).");
      return;
    }
    if (!isValidEmail(email)) {
      markInvalid(
        emailInput,
        `Ugyldig e-postadresse («${email || "tom"}»). Sjekk at det kun er én @ og riktig domene.`
      );
      return;
    }
    if (!isValidPhone(phone)) {
      markInvalid(phoneInput, "Ugyldig telefonnummer – bruk kun tall, mellomrom og evt. +47.");
      return;
    }
    const passwordError = passwordProblem(password);
    if (passwordError) {
      markInvalid(passwordInput, passwordError);
      return;
    }
    if (turnstileLoadedOk && !captchaToken) {
      showAuthMsg("Vent et øyeblikk eller kryss av sikkerhetssjekken (Turnstile) før du sender forespørsel.", "error");
      return;
    }

    const btn = registerForm.querySelector("button[type='submit']") as HTMLButtonElement;
    const origText = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Sender forespørsel…";
    try {
      const redirectTo = `${window.location.origin}${import.meta.env.BASE_URL}marked/`;
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: redirectTo,
          captchaToken: captchaToken || undefined,
          data: { full_name, phone },
        },
      });

      if (error) {
        showAuthMsg(
          error.code === "weak_password" ? PASSWORD_RULE : `Kunne ikke opprette bruker: ${error.message}`,
          "error"
        );
        return;
      }

      registerForm.reset();
      if (data.session) {
        await refreshSessionAndRender();
      } else {
        setAuthTab("login");
        showAuthMsg(
          `Bruker opprettet for ${email}! Sjekk innboksen (og søppelpost) for bekreftelseslenke før du logger inn.`,
          "success"
        );
      }
    } catch (err) {
      showAuthMsg(`Nettverksfeil: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      resetTurnstile();
      btn.disabled = false;
      btn.textContent = origText;
    }
  });

  forgotBtn.addEventListener("click", async () => {
    const emailInput = loginForm.querySelector("input[name='email']") as HTMLInputElement;
    const email = sanitizeSingleLine(emailInput.value, 254).toLowerCase();
    if (!email || !isValidEmail(email)) {
      showAuthMsg("Skriv inn en gyldig e-postadresse i feltet over først, og trykk «Glemt passord?» igjen.", "info");
      emailInput.focus();
      return;
    }
    if (turnstileLoadedOk && !captchaToken) {
      showAuthMsg("Vent et øyeblikk på sikkerhetssjekken (Turnstile) og trykk «Glemt passord?» på nytt.", "error");
      return;
    }
    forgotBtn.disabled = true;
    try {
      const redirectTo = `${window.location.origin}${import.meta.env.BASE_URL}marked/`;
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo,
        captchaToken: captchaToken || undefined,
      });
      if (error) {
        showAuthMsg(`Kunne ikke sende lenke: ${error.message}`, "error");
      } else {
        showAuthMsg("Tilbakestillingslenke er sendt på e-post.", "success");
      }
    } finally {
      resetTurnstile();
      forgotBtn.disabled = false;
    }
  });

  recoveryForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(recoveryForm);
    const password = String(fd.get("password") ?? "");
    const passwordError = passwordProblem(password);
    if (passwordError) {
      showAlert(passwordError, "error");
      return;
    }
    const btn = recoveryForm.querySelector("button[type='submit']") as HTMLButtonElement;
    btn.disabled = true;
    const { error } = await supabase.auth.updateUser({ password });
    btn.disabled = false;
    if (error) {
      // Supabase requires an aal2 session to change the password once MFA is enabled.
      if (error.code === "insufficient_aal") {
        markPasswordRecovery();
        redirectToMfa();
        return;
      }
      showAlert(
        error.code === "weak_password" ? PASSWORD_RULE : `Kunne ikke oppdatere passord: ${error.message}`,
        "error"
      );
      return;
    }
    recoveryForm.reset();
    recoveryPending = false;
    clearPasswordRecovery();
    await refreshSessionAndRender();
    showAlert("Passordet er oppdatert.", "success");
  });

  root.querySelectorAll<HTMLButtonElement>("[data-signout]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      await supabase.auth.signOut();
      currentUserId = null;
      currentProfile = null;
      allListings = [];
      adminActive = false;
      recoveryPending = false;
      clearPasswordRecovery();
      adminPanel.hidden = true;
      showAlert("");
      setOnlyView("auth");
    });
  });

  refreshStatusBtn.addEventListener("click", async () => {
    refreshStatusBtn.disabled = true;
    await refreshSessionAndRender();
    refreshStatusBtn.disabled = false;
  });

  // ---------- Profile & Data Loading ----------
  async function refreshSessionAndRender() {
    showAlert("");
    adminActive = false;
    const { data: sessionData } = await supabase.auth.getSession();
    const session = sessionData.session;
    if (!session?.user) {
      currentUserId = null;
      currentProfile = null;
      recoveryPending = false;
      clearPasswordRecovery();
      setOnlyView("auth");
      return;
    }

    currentUserId = session.user.id;

    // During a password reset only the code check Supabase itself requires applies,
    // so an admin without an authenticator can still reset their password first.
    if (recoveryPending) {
      if (await mfaChallengePending()) {
        redirectToMfa();
        return;
      }
    } else if (await redirectIfMfaRequired(currentUserId)) {
      return;
    }
    const aal = await getAal();

    const { data: profile, error } = await supabase
      .from("profiles")
      .select("*")
      .eq("id", currentUserId)
      .maybeSingle<Profile>();

    // PASSWORD_RECOVERY fires right after the reset link's code is exchanged,
    // usually while the profile request above is still in flight.
    if (recoveryPending) {
      setOnlyView("recovery");
      return;
    }

    if (error) {
      setOnlyView("pending");
      pendingTitle.textContent = "Tilgang ikke ferdig satt opp";
      pendingEmail.textContent = session.user.email ?? "";
      pendingText.textContent =
        error.code === "42501"
          ? "Databasetilgang (GRANT for authenticated) mangler i Supabase SQL Editor. Se SQL-linjene fra oppsettet."
          : `Kunne ikke hente brukerprofil (${error.message}).`;
      return;
    }

    if (!profile) {
      setOnlyView("pending");
      pendingTitle.textContent = "Profil venter på opprettelse";
      pendingEmail.textContent = session.user.email ?? "";
      pendingText.textContent =
        "Brukeren din finnes, men mangler profilrad i databasen. Kontakt administrator.";
      return;
    }

    currentProfile = profile;

    if (profile.status !== "approved") {
      setOnlyView("pending");
      pendingEmail.textContent = `${profile.full_name || "Medlem"} (${profile.email})`;
      if (profile.status === "rejected") {
        pendingTitle.textContent = "Kontoen er ikke godkjent";
        pendingText.textContent =
          "Tilgangen din til kjøp-og-salg-siden er avslått eller deaktivert. Ta kontakt med klubben dersom du mener dette er en feil.";
      } else {
        pendingTitle.textContent = "Venter på godkjenning";
        pendingText.textContent =
          "Kontoen din er registrert og venter på godkjenning fra administrator i Hamar Pistolklubb. Når du er godkjent, setter du opp tofaktor-innlogging og kan se og legge ut annonser her.";
      }
      return;
    }

    adminActive = profile.role === "admin" && aal?.currentLevel === "aal2";

    userSummary.textContent = `${profile.full_name || profile.email}${
      profile.role === "admin" ? " · Administrator" : ""
    }`;
    setOnlyView("board");

    if (adminActive) {
      adminPanel.hidden = false;
      await loadAdminUsers();
    } else {
      adminPanel.hidden = true;
    }

    await loadListings();
  }

  // ---------- Two-factor (handled on the shared /innstillinger page) ----------
  async function getAal() {
    const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    return error ? null : data;
  }

  // ---------- Admin Approval Panel ----------
  adminToggleBtn.addEventListener("click", () => {
    const expanded = adminToggleBtn.getAttribute("aria-expanded") === "true";
    adminToggleBtn.setAttribute("aria-expanded", String(!expanded));
    adminBody.hidden = expanded;
  });

  adminShowAllCheckbox.addEventListener("change", () => {
    renderAdminUsers();
  });

  async function loadAdminUsers() {
    const { data, error } = await supabase
      .from("profiles")
      .select("*")
      .order("created_at", { ascending: false });

    if (error || !data) return;
    allProfiles = data as Profile[];
    const pendingCount = allProfiles.filter((p) => p.status === "pending").length;
    adminBadge.textContent = String(pendingCount);
    adminBadge.dataset.empty = String(pendingCount === 0);

    if (pendingCount > 0) {
      adminToggleBtn.setAttribute("aria-expanded", "true");
      adminBody.hidden = false;
    }
    renderAdminUsers();
  }

  function renderAdminUsers() {
    const showAll = adminShowAllCheckbox.checked;
    const list = showAll ? allProfiles : allProfiles.filter((p) => p.status === "pending");

    adminUsersList.replaceChildren();
    if (list.length === 0) {
      const empty = document.createElement("p");
      empty.className = "mk-muted";
      empty.textContent = "Ingen brukere venter på godkjenning akkurat nå.";
      adminUsersList.append(empty);
      return;
    }

    for (const u of list) {
      const row = document.createElement("div");
      row.className = "mk-user-row";

      const info = document.createElement("div");
      info.className = "mk-user-info";

      const strong = document.createElement("strong");
      strong.textContent = u.full_name || "(Uten navn)";

      const statusBadge = document.createElement("span");
      statusBadge.className = `mk-status-pill mk-status-${u.status}`;
      statusBadge.textContent =
        u.status === "pending" ? "Venter" : u.status === "approved" ? "Godkjent" : "Avvist";
      strong.append(" ", statusBadge);

      if (u.role === "admin") {
        const adm = document.createElement("span");
        adm.className = "mk-status-pill mk-status-admin";
        adm.textContent = "Admin";
        strong.append(" ", adm);
      }

      const meta = document.createElement("span");
      meta.className = "mk-user-meta";
      meta.textContent = `${u.email}${u.phone ? ` · Tlf: ${u.phone}` : ""} · Registrert ${formatDate(u.created_at)}`;

      info.append(strong, meta);

      const actions = document.createElement("div");
      actions.className = "mk-user-actions";

      if (u.id !== currentUserId) {
        if (u.status !== "approved") {
          const approveBtn = document.createElement("button");
          approveBtn.type = "button";
          approveBtn.className = "button mk-btn-sm";
          approveBtn.textContent = "Godkjenn";
          approveBtn.addEventListener("click", () => updateUserStatus(u.id, "approved"));
          actions.append(approveBtn);
        }
        if (u.status !== "rejected") {
          const rejectBtn = document.createElement("button");
          rejectBtn.type = "button";
          rejectBtn.className = "mk-btn-outline mk-btn-sm mk-btn-danger";
          rejectBtn.textContent = u.status === "approved" ? "Deaktiver" : "Avvis";
          rejectBtn.addEventListener("click", () => updateUserStatus(u.id, "rejected"));
          actions.append(rejectBtn);
        }
      }

      row.append(info, actions);
      adminUsersList.append(row);
    }
  }

  async function updateUserStatus(userId: string, status: "approved" | "rejected") {
    const { error } = await supabase.from("profiles").update({ status }).eq("id", userId);
    if (error) {
      showAlert(`Kunne ikke oppdatere bruker: ${error.message}`, "error");
      return;
    }
    await loadAdminUsers();
  }

  // ---------- Listings Feed ----------
  async function loadListings() {
    const { data, error } = await supabase
      .from("listings")
      .select("*, profiles(full_name, email, phone)")
      .order("created_at", { ascending: false });

    if (error) {
      showAlert(`Kunne ikke hente annonser: ${error.message}`, "error");
      return;
    }

    allListings = (data ?? []) as Listing[];

    const allPaths = allListings.flatMap((l) => l.images ?? []).filter(Boolean);
    signedUrlMap = new Map();
    if (allPaths.length > 0) {
      const { data: signed } = await supabase.storage
        .from(LISTING_BUCKET)
        .createSignedUrls(allPaths, 3600);
      if (signed) {
        for (const entry of signed) {
          if (entry.path && entry.signedUrl) {
            signedUrlMap.set(entry.path, entry.signedUrl);
          }
        }
      }
    }

    renderListings();
  }

  function renderListings() {
    const category = categorySelect.value;
    const query = searchInput.value.trim().toLowerCase();
    const hideSold = hideSoldCheckbox.checked;

    const filtered = allListings.filter((item) => {
      if (hideSold && item.sold) return false;
      if (activeTypeFilter === "mine" && item.user_id !== currentUserId) return false;
      if (
        activeTypeFilter !== "alle" &&
        activeTypeFilter !== "mine" &&
        item.type !== activeTypeFilter
      ) {
        return false;
      }
      if (category !== "alle" && item.category !== category) return false;
      if (query) {
        const hay = `${item.title} ${item.description} ${item.category} ${item.profiles?.full_name ?? ""}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

    listingsGrid.replaceChildren();
    listingsEmpty.hidden = filtered.length > 0;

    for (const item of filtered) {
      const card = document.createElement("article");
      card.className = `mk-card${item.sold ? " is-sold" : ""}`;

      const media = document.createElement("div");
      media.className = "mk-card-media";
      const firstImg = listingImageUrls(item)[0];
      if (firstImg) {
        const img = document.createElement("img");
        img.src = firstImg;
        img.alt = "";
        img.loading = "lazy";
        img.decoding = "async";
        media.append(img);
      } else {
        const placeholder = document.createElement("div");
        placeholder.className = "mk-card-noimg";
        placeholder.textContent = "Ingen bilde";
        media.append(placeholder);
      }
      if (item.sold) {
        const soldTag = document.createElement("span");
        soldTag.className = "mk-tag mk-tag-sold";
        soldTag.textContent = "Solgt";
        media.append(soldTag);
      }

      const body = document.createElement("div");
      body.className = "mk-card-body";

      const priceEl = document.createElement("span");
      priceEl.className = "mk-price";
      priceEl.textContent = formatPrice(item);

      const h3 = document.createElement("h3");
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "mk-card-open";
      openBtn.dataset.listingId = item.id;
      openBtn.textContent = item.title;
      openBtn.addEventListener("click", () => openDetail(item));
      h3.append(openBtn);

      body.append(priceEl, h3);
      card.append(media, body);
      listingsGrid.append(card);
    }
  }

  function listingImageUrls(item: Listing): string[] {
    return (item.images ?? [])
      .map((p) => signedUrlMap.get(p))
      .filter((u): u is string => Boolean(u));
  }

  // ---------- Listing Detail Dialog ----------
  function buildContactLinks(item: Listing): HTMLElement {
    const contacts = document.createElement("div");
    contacts.className = "mk-seller-links";
    if (item.profiles?.email && isValidEmail(item.profiles.email.trim().toLowerCase())) {
      const cleanMail = item.profiles.email.trim().toLowerCase();
      const mail = document.createElement("a");
      mail.href = `mailto:${encodeURIComponent(cleanMail)}?subject=${encodeURIComponent(`HPK Marked: ${item.title}`)}`;
      mail.textContent = cleanMail;
      contacts.append(mail);
    }
    if (item.profiles?.phone) {
      const dial = item.profiles.phone.replace(/[^0-9+]/g, "");
      if (dial.length >= 5) {
        const tel = document.createElement("a");
        tel.href = `tel:${dial}`;
        tel.textContent = item.profiles.phone;
        contacts.append(tel);
      }
    }
    if (!contacts.childElementCount) {
      const none = document.createElement("span");
      none.className = "mk-muted";
      none.textContent = "Ingen kontaktinfo oppgitt.";
      contacts.append(none);
    }
    return contacts;
  }

  function renderDetail(item: Listing) {
    detailBody.replaceChildren();
    const imgUrls = listingImageUrls(item);

    if (imgUrls.length > 0) {
      const gallery = document.createElement("div");
      gallery.className = "mk-detail-gallery";

      let current = 0;
      const mainBtn = document.createElement("button");
      mainBtn.type = "button";
      mainBtn.className = "mk-detail-main";
      const mainImg = document.createElement("img");
      mainImg.alt = "";
      mainBtn.append(mainImg);
      mainBtn.addEventListener("click", () => openLightbox(imgUrls, current));
      gallery.append(mainBtn);

      const thumbs: HTMLButtonElement[] = [];
      const show = (idx: number) => {
        current = idx;
        mainImg.src = imgUrls[idx];
        mainBtn.setAttribute("aria-label", `Forstørr bilde ${idx + 1} av ${imgUrls.length}`);
        thumbs.forEach((t, i) => t.setAttribute("aria-current", String(i === idx)));
      };

      if (imgUrls.length > 1) {
        const strip = document.createElement("div");
        strip.className = "mk-thumb-strip";
        imgUrls.forEach((u, idx) => {
          const tBtn = document.createElement("button");
          tBtn.type = "button";
          tBtn.setAttribute("aria-label", `Vis bilde ${idx + 1}`);
          const tImg = document.createElement("img");
          tImg.src = u;
          tImg.alt = "";
          tBtn.append(tImg);
          tBtn.addEventListener("click", () => show(idx));
          thumbs.push(tBtn);
          strip.append(tBtn);
        });
        gallery.append(strip);
      }
      show(0);
      detailBody.append(gallery);
    }

    const priceEl = document.createElement("span");
    priceEl.className = "mk-price mk-detail-price";
    priceEl.textContent = formatPrice(item);

    const title = document.createElement("h3");
    title.id = "mk-detail-title";
    title.className = "mk-detail-title";
    title.textContent = item.title;

    const meta = document.createElement("div");
    meta.className = "mk-detail-meta";
    const typeTag = document.createElement("span");
    typeTag.className = item.sold ? "mk-tag mk-tag-sold" : `mk-tag mk-tag-${item.type}`;
    typeTag.textContent = item.sold ? "Solgt" : TYPE_LABELS[item.type] ?? "Selges";
    const catTag = document.createElement("span");
    catTag.className = "mk-tag mk-tag-cat";
    catTag.textContent = item.category;
    const dateEl = document.createElement("time");
    dateEl.className = "mk-date";
    dateEl.dateTime = item.created_at;
    dateEl.textContent = `Lagt ut ${formatDate(item.created_at)}`;
    meta.append(typeTag, catTag, dateEl);

    const desc = document.createElement("p");
    desc.className = "mk-desc";
    desc.textContent = item.description;

    const seller = document.createElement("section");
    seller.className = "mk-detail-section";
    const sellerHeading = document.createElement("h4");
    sellerHeading.textContent = item.type === "onskes_kjopt" ? "Kontakt kjøper" : "Kontakt selger";
    const sellerName = document.createElement("strong");
    sellerName.textContent = item.profiles?.full_name || "Klubbmedlem";
    seller.append(sellerHeading, sellerName, buildContactLinks(item));

    detailBody.append(priceEl, title, meta, desc, seller);

    const canManage = item.user_id === currentUserId || adminActive;
    if (canManage) {
      const manage = document.createElement("section");
      manage.className = "mk-detail-section";
      const manageHeading = document.createElement("h4");
      manageHeading.textContent = item.user_id === currentUserId ? "Din annonse" : "Administrer";

      const manageRow = document.createElement("div");
      manageRow.className = "mk-owner-actions";

      const soldBtn = document.createElement("button");
      soldBtn.type = "button";
      soldBtn.className = "mk-btn-outline mk-btn-sm";
      soldBtn.textContent = item.sold ? "Merk som aktiv" : "Marker solgt";
      soldBtn.addEventListener("click", () => toggleSold(item));

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "mk-btn-outline mk-btn-sm mk-btn-danger";
      delBtn.textContent = "Slett annonse";
      delBtn.addEventListener("click", () => deleteListing(item));

      manageRow.append(soldBtn, delBtn);
      manage.append(manageHeading, manageRow);
      detailBody.append(manage);
    }
  }

  function openDetail(item: Listing) {
    detailListingId = item.id;
    renderDetail(item);
    detailModal.hidden = false;
    detailBody.scrollTop = 0;
    document.body.style.overflow = "hidden";
    detailCloseBtn.focus();
  }

  function closeDetail() {
    if (detailModal.hidden) return;
    detailModal.hidden = true;
    document.body.style.overflow = "";
    const id = detailListingId;
    detailListingId = null;
    if (id) {
      listingsGrid.querySelector<HTMLButtonElement>(`[data-listing-id="${CSS.escape(id)}"]`)?.focus();
    }
  }

  detailModal.querySelectorAll("[data-detail-close]").forEach((el) => {
    el.addEventListener("click", closeDetail);
  });

  typeFilterBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      activeTypeFilter = btn.dataset.filterType ?? "alle";
      typeFilterBtns.forEach((b) =>
        b.setAttribute("aria-pressed", String(b === btn))
      );
      renderListings();
    });
  });
  categorySelect.addEventListener("change", renderListings);
  searchInput.addEventListener("input", renderListings);
  hideSoldCheckbox.addEventListener("change", renderListings);

  async function toggleSold(item: Listing) {
    const { error } = await supabase
      .from("listings")
      .update({ sold: !item.sold })
      .eq("id", item.id);
    if (error) {
      showAlert(`Kunne ikke oppdatere annonse: ${error.message}`, "error");
      return;
    }
    item.sold = !item.sold;
    renderListings();
    if (detailListingId === item.id) renderDetail(item);
  }

  async function deleteListing(item: Listing) {
    if (!window.confirm(`Vil du slette annonsen «${item.title}» permanent?`)) return;

    const { error } = await supabase.from("listings").delete().eq("id", item.id);
    if (error) {
      showAlert(`Kunne ikke slette annonse: ${error.message}`, "error");
      return;
    }

    if (item.images && item.images.length > 0) {
      await supabase.storage.from(LISTING_BUCKET).remove(item.images);
    }

    allListings = allListings.filter((l) => l.id !== item.id);
    if (detailListingId === item.id) closeDetail();
    renderListings();
    showAlert("Annonsen er slettet.", "success");
  }

  // ---------- Create New Listing & Multi-Photo Upload ----------
  function openComposer() {
    composerMsg.hidden = true;
    composerModal.hidden = false;
    document.body.style.overflow = "hidden";
    (composerForm.querySelector("input[name='title']") as HTMLInputElement)?.focus();
  }

  function closeComposer() {
    composerModal.hidden = true;
    document.body.style.overflow = "";
  }

  function clearSelectedImages() {
    selectedFiles.forEach((p) => URL.revokeObjectURL(p.previewUrl));
    selectedFiles = [];
    renderPhotoPreviews();
  }

  newPostBtn.addEventListener("click", openComposer);
  composerModal.querySelectorAll("[data-composer-close]").forEach((el) => {
    el.addEventListener("click", closeComposer);
  });

  composerType.addEventListener("change", () => {
    priceGroup.hidden = composerType.value === "gis_bort";
  });

  priceInput.addEventListener("input", () => {
    const digits = priceInput.value.replace(/\D/g, "");
    if (digits !== priceInput.value) priceInput.value = digits;
  });

  photoInput.addEventListener("change", async () => {
    const files = Array.from(photoInput.files ?? []);
    photoInput.value = "";
    if (!files.length) return;

    composerMsg.hidden = true;
    const remaining = MAX_IMAGES_PER_POST - selectedFiles.length;
    if (remaining <= 0) {
      composerMsg.textContent = `Du kan legge ved maks ${MAX_IMAGES_PER_POST} bilder per annonse.`;
      composerMsg.dataset.kind = "error";
      composerMsg.hidden = false;
      return;
    }

    const rejected: string[] = [];
    for (const file of files.slice(0, remaining)) {
      if (!(await hasValidImageSignature(file))) {
        rejected.push(file.name);
        continue;
      }
      selectedFiles.push({
        id: crypto.randomUUID(),
        file,
        previewUrl: URL.createObjectURL(file),
      });
    }
    if (rejected.length > 0) {
      composerMsg.textContent = `Avvist ugyldig bildefil (${rejected.join(", ")}) – kun ekte JPEG, PNG og WebP godtas.`;
      composerMsg.dataset.kind = "error";
      composerMsg.hidden = false;
    }
    renderPhotoPreviews();
  });

  function renderPhotoPreviews() {
    photoCountLabel.textContent = `${selectedFiles.length} / ${MAX_IMAGES_PER_POST} bilder valgt`;
    photoPreviews.replaceChildren();
    for (const item of selectedFiles) {
      const box = document.createElement("div");
      box.className = "mk-preview-item";

      const img = document.createElement("img");
      img.src = item.previewUrl;
      img.alt = item.file.name;

      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "mk-preview-remove";
      rm.setAttribute("aria-label", `Fjern bilde ${item.file.name}`);
      rm.textContent = "×";
      rm.addEventListener("click", () => {
        URL.revokeObjectURL(item.previewUrl);
        selectedFiles = selectedFiles.filter((f) => f.id !== item.id);
        renderPhotoPreviews();
      });

      box.append(img, rm);
      photoPreviews.append(box);
    }
  }

  composerForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!currentUserId) return;

    composerMsg.hidden = true;
    const fd = new FormData(composerForm);
    const type = (fd.get("type") as ListingType) || "selges";
    const category = sanitizeSingleLine(String(fd.get("category") ?? "Annet"), 40);
    const title = sanitizeSingleLine(String(fd.get("title") ?? ""), 120);
    const rawPrice = String(fd.get("price") ?? "").trim();
    const description = sanitizeMultiline(String(fd.get("description") ?? ""), 4000);

    if (title.length < 3) {
      composerMsg.textContent = "Tittelen må være minst 3 tegn.";
      composerMsg.dataset.kind = "error";
      composerMsg.hidden = false;
      return;
    }
    if (description.length < 5) {
      composerMsg.textContent = "Skriv litt mer i beskrivelsen (minst 5 tegn).";
      composerMsg.dataset.kind = "error";
      composerMsg.hidden = false;
      return;
    }

    const parsedPrice = rawPrice === "" ? null : parseInt(rawPrice, 10);
    if (parsedPrice !== null && (Number.isNaN(parsedPrice) || parsedPrice < 0 || parsedPrice > 500000)) {
      composerMsg.textContent = "Prisen må være mellom 0 og 500 000 kr.";
      composerMsg.dataset.kind = "error";
      composerMsg.hidden = false;
      return;
    }
    const price = type === "gis_bort" ? null : parsedPrice;

    submitPostBtn.disabled = true;
    const originalBtnText = submitPostBtn.textContent;
    submitPostBtn.textContent =
      selectedFiles.length > 0 ? "Verifiserer og laster opp bilder…" : "Publiserer…";

    const uploadedPaths: string[] = [];
    try {
      for (const item of selectedFiles) {
        const { blob, mime } = await compressImageForUpload(item.file);
        const { data: uploadRes, error: upErr } = await supabase.functions.invoke<{ path?: string; error?: string }>(
          "upload-marked-image",
          {
            body: blob,
            headers: { "Content-Type": mime },
          }
        );
        if (upErr) {
          let detail = upErr.message;
          if (upErr instanceof FunctionsHttpError) {
            try {
              const errJson = (await upErr.context.json()) as { error?: string };
              if (errJson?.error) detail = errJson.error;
            } catch {}
          }
          throw new Error(`Bildeopplasting avvist: ${detail}`);
        }
        if (!uploadRes?.path) {
          throw new Error("Bildeopplasting feilet: mangler filsti fra server.");
        }
        uploadedPaths.push(uploadRes.path);
      }

      submitPostBtn.textContent = "Lagrer annonse…";
      const { error: insErr } = await supabase.from("listings").insert({
        user_id: currentUserId,
        type,
        category,
        title,
        price,
        description,
        images: uploadedPaths,
      });

      if (insErr) {
        throw new Error(insErr.message);
      }

      composerForm.reset();
      priceGroup.hidden = false;
      clearSelectedImages();
      closeComposer();
      await loadListings();
      showAlert("Annonsen er publisert!", "success");
    } catch (err) {
      if (uploadedPaths.length > 0) {
        await supabase.storage.from(LISTING_BUCKET).remove(uploadedPaths);
      }
      composerMsg.textContent = err instanceof Error ? err.message : "Noe gikk galt.";
      composerMsg.dataset.kind = "error";
      composerMsg.hidden = false;
    } finally {
      submitPostBtn.disabled = false;
      submitPostBtn.textContent = originalBtnText;
    }
  });

  // ---------- Lightbox ----------
  function openLightbox(urls: string[], index: number) {
    lightboxUrls = urls;
    lightboxIndex = index;
    updateLightbox();
    lightbox.hidden = false;
    document.body.style.overflow = "hidden";
  }

  function closeLightbox() {
    lightbox.hidden = true;
    // The detail dialog may still be open underneath and needs the scroll lock.
    document.body.style.overflow = detailModal.hidden ? "" : "hidden";
  }

  function updateLightbox() {
    if (!lightboxUrls.length) return;
    lightboxIndex = (lightboxIndex + lightboxUrls.length) % lightboxUrls.length;
    lightboxImg.src = lightboxUrls[lightboxIndex];
    lightboxCounter.textContent = `${lightboxIndex + 1} / ${lightboxUrls.length}`;
    const multi = lightboxUrls.length > 1;
    lightboxPrev.hidden = !multi;
    lightboxNext.hidden = !multi;
  }

  lightboxPrev.addEventListener("click", () => {
    lightboxIndex--;
    updateLightbox();
  });
  lightboxNext.addEventListener("click", () => {
    lightboxIndex++;
    updateLightbox();
  });
  lightbox.querySelectorAll("[data-lightbox-close]").forEach((el) => {
    el.addEventListener("click", closeLightbox);
  });

  let touchStartX = 0;
  lightbox.addEventListener(
    "touchstart",
    (e) => {
      touchStartX = e.touches[0].clientX;
    },
    { passive: true }
  );
  lightbox.addEventListener(
    "touchend",
    (e) => {
      const dx = e.changedTouches[0].clientX - touchStartX;
      if (Math.abs(dx) > 45 && lightboxUrls.length > 1) {
        lightboxIndex += dx < 0 ? 1 : -1;
        updateLightbox();
      }
    },
    { passive: true }
  );

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!lightbox.hidden) closeLightbox();
      else if (!detailModal.hidden) closeDetail();
      else if (!composerModal.hidden) closeComposer();
    } else if (!lightbox.hidden && lightboxUrls.length > 1) {
      if (e.key === "ArrowLeft") {
        lightboxIndex--;
        updateLightbox();
      } else if (e.key === "ArrowRight") {
        lightboxIndex++;
        updateLightbox();
      }
    }
  });

  supabase.auth.onAuthStateChange((event) => {
    if (event === "PASSWORD_RECOVERY") {
      recoveryPending = true;
      markPasswordRecovery();
      // Defer: awaiting auth calls inside this callback can deadlock the auth lock.
      setTimeout(() => void routeRecovery(), 0);
    }
  });

  async function routeRecovery() {
    if (await mfaChallengePending()) {
      redirectToMfa();
      return;
    }
    setOnlyView("recovery");
  }

  // ---------- Email link callbacks (PKCE) ----------
  const AUTH_URL_PARAMS = ["code", "sb_flow_id", "error", "error_code", "error_description"];

  function readAuthLinkProblem(initError: Error | null): string | null {
    const url = new URL(window.location.href);
    const hash = new URLSearchParams(url.hash.slice(1));
    const get = (k: string) => url.searchParams.get(k) ?? hash.get(k);

    if (get("error_code") === "otp_expired") {
      return "Lenken er utløpt eller allerede brukt. Be om en ny lenke.";
    }
    if (initError || get("error") || hash.has("access_token")) {
      return "Lenken er ugyldig eller fra en eldre e-post. Be om en ny lenke.";
    }
    // A successful exchange removes ?code= during initialization, so one that is
    // still here could not be redeemed: the link was opened in a different browser
    // than the one that requested it (even if another account is signed in here).
    if (get("code")) {
      return "Lenken må åpnes i samme nettleser som du ba om den fra. Har du bekreftet e-posten din, kan du logge inn nå. Glemt passord? Be om en ny lenke her.";
    }
    return null;
  }

  function stripAuthParamsFromUrl() {
    const url = new URL(window.location.href);
    const hash = new URLSearchParams(url.hash.slice(1));
    let changed = false;
    for (const key of AUTH_URL_PARAMS) {
      if (url.searchParams.has(key)) {
        url.searchParams.delete(key);
        changed = true;
      }
    }
    if (["access_token", "refresh_token", "error", "error_code", "type"].some((k) => hash.has(k))) {
      url.hash = "";
      changed = true;
    }
    if (changed) window.history.replaceState(window.history.state, "", url.toString());
  }

  async function start() {
    const { error: initError } = await supabase.auth.initialize();
    const problem = readAuthLinkProblem(initError);
    stripAuthParamsFromUrl();

    await refreshSessionAndRender();
    if (problem) {
      if (!authView.hidden) showAuthMsg(problem, "error");
      else showAlert(problem, "error");
    }
  }

  start();
}
