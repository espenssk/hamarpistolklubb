// Web3Forms access key (form "Hamar Pistolklubb" at app.web3forms.com) used
// by /kontakt and /sikkerhetskurs. No backend code required. The key is meant
// to be public - it can only deliver submissions to the form owner's inbox.
export const WEB3FORMS_ACCESS_KEY = "5a4dc865-99ac-4e39-91ca-23a30eeb1cb5";

type Web3FormOptions = {
  /** Runs right before sending, e.g. to set a topic-specific e-mail subject. */
  beforeSubmit?: (form: HTMLFormElement) => void;
  onSuccess: (form: HTMLFormElement, status: HTMLElement) => void;
};

// Progressive enhancement: submit via fetch so we can show inline feedback
// instead of Web3Forms' own pages. Without JavaScript the form falls back to
// a normal POST + the hidden "redirect" field. The ready flag prevents
// binding the submit handler twice, which would send the form twice.
export function bindWeb3Form(form: HTMLFormElement | null, { beforeSubmit, onSuccess }: Web3FormOptions) {
  if (!form || form.dataset.formReady === "true") return;
  form.dataset.formReady = "true";

  const status = form.querySelector<HTMLElement>(".form-status");

  // Native validation already blocks submitting without the required
  // checkboxes; this only replaces the browser's default English wording.
  form
    .querySelectorAll<HTMLInputElement>("input[type='checkbox'][data-required-message]")
    .forEach((checkbox) => {
      const setMessage = () =>
        checkbox.setCustomValidity(checkbox.checked ? "" : checkbox.dataset.requiredMessage ?? "");
      setMessage();
      checkbox.addEventListener("change", setMessage);
    });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!status) return;

    beforeSubmit?.(form);

    // hCaptcha renders a hidden textarea named "h-captcha-response" once
    // solved. If it's empty, the widget hasn't been completed yet - block
    // the submit instead of letting Web3Forms reject it after the fact.
    const hCaptchaField = form.querySelector<HTMLTextAreaElement>("textarea[name='h-captcha-response']");
    if (form.querySelector(".h-captcha") && !hCaptchaField?.value) {
      status.textContent = "Bekreft at du ikke er en robot (hCaptcha) før du sender.";
      status.dataset.state = "error";
      return;
    }

    status.textContent = "Sender...";
    status.dataset.state = "";

    const submitButton = form.querySelector<HTMLButtonElement>("button[type='submit']");
    submitButton?.setAttribute("disabled", "true");

    try {
      const response = await fetch(form.action, {
        method: "POST",
        body: new FormData(form),
        headers: { Accept: "application/json" },
      });
      const result = await response.json();

      if (result.success) {
        onSuccess(form, status);
      } else {
        throw new Error(result.message || "Ukjent feil");
      }
    } catch (error) {
      status.textContent = "Noe gikk galt. Prøv igjen, eller send oss en e-post direkte.";
      status.dataset.state = "error";
    } finally {
      submitButton?.removeAttribute("disabled");
    }
  });
}
