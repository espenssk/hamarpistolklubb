// Logged-out fast path for the member pages (Forum, Kjøp og salg). This file must not
// import Supabase: it shows the login card straight away and loads the page's client
// (with the Supabase SDK) in the background or as soon as the visitor uses the card.

function hasSavedSessionOrCallback(): boolean {
  try {
    if (
      location.hash.includes("access_token") ||
      location.hash.includes("type=recovery") ||
      location.search.includes("code=") ||
      location.href.includes("error_code=")
    ) {
      return true;
    }
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) ?? "";
      if (key.startsWith("sb-") && key.endsWith("-auth-token")) return true;
    }
  } catch {}
  return false;
}

interface BootstrapOptions {
  rootId: string;
  loadingId: string;
  /** Imports the page client and initialises it (sets root.dataset.ready = "true"). */
  load: () => Promise<void>;
}

export function bootstrapMemberPage({ rootId, loadingId, load }: BootstrapOptions) {
  const root = document.getElementById(rootId);
  if (!root || root.dataset.ready === "true" || root.dataset.bootstrapped === "true") return;
  root.dataset.bootstrapped = "true";

  let loading: Promise<void> | null = null;
  const loadOnce = () => (loading ??= load());

  if (hasSavedSessionOrCallback()) {
    void loadOnce();
    return;
  }

  const loadingView = document.getElementById(loadingId);
  const authView = document.getElementById("auth-view");
  const loginForm = document.getElementById("auth-login-form") as HTMLFormElement | null;
  const registerForm = document.getElementById("auth-register-form") as HTMLFormElement | null;
  if (loadingView) loadingView.hidden = true;
  if (authView) authView.hidden = false;

  // Until the client has loaded, switch tabs here; authClient.ts takes over afterwards.
  const tabs = root.querySelectorAll<HTMLButtonElement>("[data-auth-tab]");
  tabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (root.dataset.ready === "true") return;
      const isRegister = btn.dataset.authTab === "register";
      tabs.forEach((b) => {
        const active = (b.dataset.authTab === "register") === isRegister;
        b.setAttribute("aria-selected", String(active));
        b.classList.toggle("is-active", active);
      });
      if (loginForm) loginForm.hidden = isRegister;
      if (registerForm) registerForm.hidden = !isRegister;
      void loadOnce();
    });
  });

  const trigger = () => void loadOnce();
  root.addEventListener("focusin", trigger, { once: true });
  root.addEventListener("pointerdown", trigger, { once: true });
  // Also warm up after first paint so Cloudflare Turnstile solves in the background.
  if ("requestIdleCallback" in window) {
    window.requestIdleCallback(trigger, { timeout: 900 });
  } else {
    setTimeout(trigger, 350);
  }

  [loginForm, registerForm].forEach((form) => {
    form?.addEventListener("submit", async (e) => {
      if (root.dataset.ready === "true") return;
      e.preventDefault();
      await loadOnce();
      form.requestSubmit();
    });
  });
}
