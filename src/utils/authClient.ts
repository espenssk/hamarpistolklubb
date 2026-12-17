import { supabase } from "./supabase";
import {
  clearPasswordRecovery,
  hasPendingPasswordRecovery,
  markPasswordRecovery,
  mfaChallengePending,
  redirectIfMfaRequired,
  redirectToMfa,
} from "./mfaClient";
import { isValidEmail, isValidPhone, sanitizeSingleLine } from "./textInput";
import { loadTurnstileApi, TURNSTILE_SITE_KEY } from "./turnstile";

// Login, sign-up, forgotten password and new-password flow shared by the member pages
// (Forum and Kjøp og salg). Works with the markup in src/components/MemberAuth.astro.

export type AlertKind = "info" | "error" | "success";

// Mirrors the Supabase Auth password policy (min. 12 characters, letters and digits).
const PASSWORD_RULE = "Passordet må ha minst 12 tegn og inneholde både bokstaver (a–z) og tall.";

function passwordProblem(password: string): string | null {
  if (password.length > 72) return "Passordet kan være maks 72 tegn.";
  if (password.length < 12 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) return PASSWORD_RULE;
  return null;
}

const AUTH_URL_PARAMS = ["code", "sb_flow_id", "error", "error_code", "error_description"];

export interface MemberAuthOptions {
  /** Re-renders the page after sign-in or a password change. */
  onSignedIn: () => Promise<void>;
  /** Shows a message in the page's main alert, outside the login card. */
  showPageAlert: (message: string, kind?: AlertKind) => void;
  /** Shows the new-password form (the page hides its other views). */
  showRecoveryView: () => void;
}

export interface MemberAuth {
  authView: HTMLElement;
  recoveryView: HTMLElement;
  /** Call whenever the login card becomes visible, so the captcha is (re)mounted. */
  onAuthViewShown(): void;
  /** True while a password reset from an email link is in progress. */
  readonly recoveryPending: boolean;
  /** Clears the reset state, e.g. on sign-out or when there is no session. */
  endRecovery(): void;
  /**
   * Returns true when the page must stop rendering because the user was sent to
   * /innstillinger for two-factor, or the new-password form is shown instead.
   */
  gate(userId: string): Promise<boolean>;
  /** Finishes an email link (sign-up confirmation or password reset) and returns a problem to show, if any. */
  handleEmailLink(): Promise<string | null>;
  showLinkProblem(problem: string): void;
}

export function initMemberAuth(options: MemberAuthOptions): MemberAuth {
  const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const authView = byId("auth-view");
  const recoveryView = byId("auth-recovery");
  const authTabs = authView.querySelectorAll<HTMLButtonElement>("[data-auth-tab]");
  const loginForm = byId<HTMLFormElement>("auth-login-form");
  const registerForm = byId<HTMLFormElement>("auth-register-form");
  const forgotBtn = byId<HTMLButtonElement>("auth-forgot-btn");
  const recoveryForm = byId<HTMLFormElement>("auth-recovery-form");
  const authMsg = byId("auth-msg");

  // Email links return to the page the user started on (Forum or Kjøp og salg).
  const returnUrl = `${location.origin}${location.pathname}`;

  // A password reset may continue here after the code was entered on /innstillinger.
  let recoveryPending = hasPendingPasswordRecovery();

  // The tab may already have been switched by the logged-out fast path (memberBootstrap.ts).
  let activeAuthTab: "login" | "register" = registerForm.hidden ? "login" : "register";
  let turnstileWidgetId: string | null = null;
  let captchaToken = "";
  let turnstileLoadedOk = false;

  async function mountTurnstileForActiveTab() {
    if (authView.hidden) return;
    const slot = byId(activeAuthTab === "register" ? "auth-register-turnstile" : "auth-login-turnstile");
    if (!slot) return;

    const api = await loadTurnstileApi();
    if (!api || !document.body.contains(slot) || authView.hidden) return;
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

  function showAuthMsg(message: string, kind: AlertKind = "info") {
    authMsg.textContent = message;
    authMsg.dataset.kind = kind;
    authMsg.hidden = !message;
  }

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
    btn.addEventListener("click", () => setAuthTab(btn.dataset.authTab === "register" ? "register" : "login"));
  });

  function clearInvalidInputs(form: HTMLFormElement) {
    form.querySelectorAll("[aria-invalid='true']").forEach((el) => el.removeAttribute("aria-invalid"));
  }

  authView.addEventListener("input", (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.getAttribute("aria-invalid") === "true") target.removeAttribute("aria-invalid");
  });

  function markInvalid(input: HTMLElement | null, message: string) {
    if (input) {
      input.setAttribute("aria-invalid", "true");
      input.focus();
    }
    showAuthMsg(message, "error");
    authMsg.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function errorText(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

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
      await options.onSignedIn();
    } catch (err) {
      showAuthMsg(`Nettverksfeil ved innlogging: ${errorText(err)}`, "error");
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
      markInvalid(emailInput, `Ugyldig e-postadresse («${email || "tom"}»). Sjekk at det kun er én @ og riktig domene.`);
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
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: returnUrl,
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
        await options.onSignedIn();
      } else {
        setAuthTab("login");
        showAuthMsg(
          `Bruker opprettet for ${email}! Sjekk innboksen (og søppelpost) for bekreftelseslenke før du logger inn.`,
          "success"
        );
      }
    } catch (err) {
      showAuthMsg(`Nettverksfeil: ${errorText(err)}`, "error");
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
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: returnUrl,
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

  function endRecovery() {
    recoveryPending = false;
    clearPasswordRecovery();
  }

  recoveryForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const password = String(new FormData(recoveryForm).get("password") ?? "");
    const passwordError = passwordProblem(password);
    if (passwordError) {
      options.showPageAlert(passwordError, "error");
      return;
    }
    const btn = recoveryForm.querySelector("button[type='submit']") as HTMLButtonElement;
    btn.disabled = true;
    const { error } = await supabase.auth.updateUser({ password });
    btn.disabled = false;
    if (error) {
      // Supabase requires an aal2 session to change the password once two-factor is on.
      if (error.code === "insufficient_aal") {
        markPasswordRecovery();
        redirectToMfa();
        return;
      }
      options.showPageAlert(
        error.code === "weak_password" ? PASSWORD_RULE : `Kunne ikke oppdatere passord: ${error.message}`,
        "error"
      );
      return;
    }
    recoveryForm.reset();
    endRecovery();
    await options.onSignedIn();
    options.showPageAlert("Passordet er oppdatert.", "success");
  });

  async function routeRecovery() {
    if (await mfaChallengePending()) {
      redirectToMfa();
      return;
    }
    options.showRecoveryView();
  }

  supabase.auth.onAuthStateChange((event) => {
    if (event === "PASSWORD_RECOVERY") {
      recoveryPending = true;
      markPasswordRecovery();
      // Defer: awaiting auth calls inside this callback can deadlock the auth lock.
      setTimeout(() => void routeRecovery(), 0);
    }
  });

  function readAuthLinkProblem(initError: Error | null): string | null {
    const url = new URL(location.href);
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
    const url = new URL(location.href);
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
    if (changed) history.replaceState(history.state, "", url.toString());
  }

  return {
    authView,
    recoveryView,
    onAuthViewShown: () => void mountTurnstileForActiveTab(),
    get recoveryPending() {
      return recoveryPending;
    },
    endRecovery,
    async gate(userId: string) {
      // During a password reset only the code check Supabase itself requires applies,
      // so a member without an authenticator can still reset their password first.
      if (recoveryPending) {
        if (await mfaChallengePending()) {
          redirectToMfa();
        } else {
          options.showRecoveryView();
        }
        return true;
      }
      return redirectIfMfaRequired(userId);
    },
    async handleEmailLink() {
      const { error } = await supabase.auth.initialize();
      const problem = readAuthLinkProblem(error);
      stripAuthParamsFromUrl();
      return problem;
    },
    showLinkProblem(problem: string) {
      if (!authView.hidden) showAuthMsg(problem, "error");
      else options.showPageAlert(problem, "error");
    },
  };
}
