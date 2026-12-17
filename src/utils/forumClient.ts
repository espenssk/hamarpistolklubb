import {
  supabase,
  type ForumCategory,
  type ForumReply,
  type ForumThread,
  type Profile,
} from "./supabase";
import { redirectIfMfaRequired } from "./mfaClient";
import { loadTurnstileApi, TURNSTILE_SITE_KEY } from "./turnstile";

type ListFilter = "alle" | ForumCategory | "mine";
type AlertKind = "info" | "error" | "success";

const CATEGORY_LABELS: Record<ForumCategory, string> = {
  generelt: "Generelt",
  arrangementer: "Arrangementer",
};

const CONTROL_OR_BIDI_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const MULTILINE_CONTROL_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?]/gi;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function sanitizeSingleLine(raw: string, maxLen: number): string {
  return raw.replace(CONTROL_OR_BIDI_RE, "").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function sanitizeMultiline(raw: string, maxLen: number): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(MULTILINE_CONTROL_RE, "")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim()
    .slice(0, maxLen);
}

const rtf = new Intl.RelativeTimeFormat("nb-NO", { numeric: "auto" });

function relativeTime(iso: string): string {
  const diffSec = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(diffSec);
  if (abs < 60) return "akkurat nå";
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diffSec / 3600), "hour");
  if (abs < 86400 * 7) return rtf.format(Math.round(diffSec / 86400), "day");
  return new Date(iso).toLocaleDateString("nb-NO", { day: "numeric", month: "short", year: "numeric" });
}

function fullDateTime(iso: string): string {
  return new Date(iso).toLocaleString("nb-NO", { dateStyle: "long", timeStyle: "short" });
}

// Events saved without a time are stored at local midnight and shown as date-only.
function hasEventTime(d: Date): boolean {
  return d.getHours() !== 0 || d.getMinutes() !== 0;
}

function formatEventDate(iso: string): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString("nb-NO", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  if (!hasEventTime(d)) return date;
  return `${date} kl. ${d.toLocaleTimeString("nb-NO", { hour: "2-digit", minute: "2-digit" })}`;
}

function isPastEvent(iso: string): boolean {
  const d = new Date(iso);
  if (!hasEventTime(d)) {
    const endOfDay = new Date(d);
    endOfDay.setHours(23, 59, 59, 999);
    return endOfDay.getTime() < Date.now();
  }
  return d.getTime() < Date.now();
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  const first = parts[0][0] ?? "";
  const last = parts.length > 1 ? (parts[parts.length - 1][0] ?? "") : "";
  return (first + last).toUpperCase();
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { className?: string; text?: string; attrs?: Record<string, string> } = {},
  children: (Node | string | null | false)[] = []
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.text !== undefined) node.textContent = props.text;
  if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) node.setAttribute(k, v);
  for (const child of children) {
    if (child === null || child === false) continue;
    node.append(child);
  }
  return node;
}

/** Renders user text as DOM text nodes, turning http(s) URLs into safe links. */
function renderRichText(container: HTMLElement, text: string) {
  container.replaceChildren();
  let last = 0;
  for (const match of text.matchAll(URL_RE)) {
    const idx = match.index ?? 0;
    if (idx > last) container.append(text.slice(last, idx));
    const a = el("a", { text: match[0], attrs: { href: match[0], target: "_blank", rel: "noopener noreferrer nofollow ugc" } });
    container.append(a);
    last = idx + match[0].length;
  }
  if (last < text.length) container.append(text.slice(last));
}

function friendlyError(error: { code?: string; message?: string } | null | undefined, fallback: string): string {
  if (!error) return fallback;
  if (error.code === "42501") {
    return error.message?.includes("administrator")
      ? error.message
      : "Du har ikke tilgang til å gjøre dette (tråden kan være låst, eller du har nådd døgngrensen for innlegg).";
  }
  if (error.code === "23514") return "Innholdet ble avvist – sjekk lengde på tittel og tekst.";
  return `${fallback} (${error.message ?? "ukjent feil"})`;
}

export function initForumPage() {
  const root = document.getElementById("forum-app");
  if (!root || root.dataset.ready === "true") return;
  root.dataset.ready = "true";

  const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

  const loadingView = $("fm-loading");
  const authView = $("fm-auth");
  const pendingView = $("fm-pending");
  const boardView = $("fm-board");
  const globalAlert = $("fm-alert");

  const loginForm = $<HTMLFormElement>("fm-login-form");
  const authMsg = $("fm-auth-msg");
  const pendingTitle = $("fm-pending-title");
  const pendingEmail = $("fm-pending-email");
  const pendingText = $("fm-pending-text");
  const refreshStatusBtn = $<HTMLButtonElement>("fm-refresh-status");

  const userSummary = $("fm-user-summary");
  const newBtn = $<HTMLButtonElement>("fm-new-btn");

  const listView = $("fm-list-view");
  const filterBtns = root.querySelectorAll<HTMLButtonElement>("[data-filter]");
  const searchInput = $<HTMLInputElement>("fm-search");
  const groupsEl = $("fm-thread-groups");
  const emptyEl = $("fm-empty");

  const threadView = $("fm-thread-view");
  const backLink = $<HTMLAnchorElement>("fm-back");
  const threadTags = $("fm-thread-tags");
  const threadTitle = $("fm-thread-title");
  const threadByline = $("fm-thread-byline");
  const threadEvent = $("fm-thread-event");
  const threadBody = $("fm-thread-body");
  const threadActions = $("fm-thread-actions");
  const repliesHeading = $("fm-replies-heading");
  const repliesEl = $("fm-replies");
  const lockedNote = $("fm-locked-note");
  const replyForm = $<HTMLFormElement>("fm-reply-form");
  const replyBody = $<HTMLTextAreaElement>("fm-reply-body");
  const replyMsg = $("fm-reply-msg");
  const replyingTo = $("fm-replying-to");
  const replyingToText = $("fm-replying-to-text");
  const replyingCancel = $<HTMLButtonElement>("fm-replying-cancel");
  const replySubmit = $<HTMLButtonElement>("fm-reply-submit");

  const composerModal = $("fm-composer-modal");
  const composerHeading = $("fm-composer-heading");
  const composerForm = $<HTMLFormElement>("fm-composer-form");
  const composerCategory = $<HTMLSelectElement>("fm-composer-category");
  const composerMsg = $("fm-composer-msg");
  const composerSubmit = $<HTMLButtonElement>("fm-composer-submit");
  const eventFields = $<HTMLFieldSetElement>("fm-event-fields");

  let profile: Profile | null = null;
  let threads: ForumThread[] = [];
  let currentThread: ForumThread | null = null;
  let currentReplies: ForumReply[] = [];
  let replyParent: ForumReply | null = null;
  let editingThreadId: string | null = null;
  let activeFilter: ListFilter = "alle";
  let lastFocusBeforeModal: HTMLElement | null = null;
  const listTitle = document.title;

  let turnstileWidgetId: string | null = null;
  let captchaToken = "";
  let turnstileLoadedOk = false;

  const isAdmin = () => profile?.role === "admin";
  const canModify = (ownerId: string | null) => Boolean(profile && ((ownerId && profile.id === ownerId) || isAdmin()));

  function setAlert(target: HTMLElement, message: string, kind: AlertKind = "info") {
    target.textContent = message;
    target.dataset.kind = kind;
    target.hidden = !message;
  }

  function setOnlyView(view: "loading" | "auth" | "pending" | "board") {
    loadingView.hidden = view !== "loading";
    authView.hidden = view !== "auth";
    pendingView.hidden = view !== "pending";
    boardView.hidden = view !== "board";
    if (view === "auth") mountTurnstile();
  }

  // ---------- Auth ----------
  async function mountTurnstile() {
    const slot = document.getElementById("fm-login-turnstile");
    if (!slot || authView.hidden) return;
    const api = await loadTurnstileApi();
    if (!api || !document.body.contains(slot) || authView.hidden) return;
    turnstileLoadedOk = true;
    if (turnstileWidgetId) {
      try {
        api.remove(turnstileWidgetId);
      } catch {}
    }
    captchaToken = "";
    slot.replaceChildren();
    turnstileWidgetId = api.render(slot, {
      sitekey: TURNSTILE_SITE_KEY,
      theme: "light",
      callback: (token) => (captchaToken = token),
      "expired-callback": () => (captchaToken = ""),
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

  loginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    setAlert(authMsg, "");
    const emailInput = loginForm.elements.namedItem("email") as HTMLInputElement;
    const passwordInput = loginForm.elements.namedItem("password") as HTMLInputElement;
    const email = sanitizeSingleLine(emailInput.value, 254).toLowerCase();
    const password = passwordInput.value;
    if (!email.includes("@") || !password) {
      setAlert(authMsg, "Skriv inn e-post og passord.", "error");
      return;
    }
    if (turnstileLoadedOk && !captchaToken) {
      setAlert(authMsg, "Vent et øyeblikk på sikkerhetssjekken før du logger inn.", "error");
      return;
    }
    const btn = loginForm.querySelector<HTMLButtonElement>("button[type='submit']")!;
    btn.disabled = true;
    btn.textContent = "Logger inn…";
    try {
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
        options: captchaToken ? { captchaToken } : undefined,
      });
      if (error) {
        setAlert(
          authMsg,
          error.message.includes("Email not confirmed")
            ? "E-posten din er ikke bekreftet ennå. Sjekk innboksen for bekreftelseslenken."
            : error.message.toLowerCase().includes("captcha")
              ? "Sikkerhetssjekken må fullføres på nytt. Prøv igjen."
              : "Feil e-post eller passord.",
          "error"
        );
        return;
      }
      loginForm.reset();
      await refreshSessionAndRender();
    } catch (err) {
      setAlert(authMsg, `Nettverksfeil ved innlogging: ${err instanceof Error ? err.message : String(err)}`, "error");
    } finally {
      resetTurnstile();
      btn.disabled = false;
      btn.textContent = "Logg inn";
    }
  });

  root.querySelectorAll<HTMLButtonElement>("[data-signout]").forEach((btn) =>
    btn.addEventListener("click", async () => {
      await supabase.auth.signOut();
      profile = null;
      threads = [];
      setAlert(globalAlert, "");
      setOnlyView("auth");
    })
  );

  refreshStatusBtn.addEventListener("click", async () => {
    refreshStatusBtn.disabled = true;
    await refreshSessionAndRender();
    refreshStatusBtn.disabled = false;
  });

  async function refreshSessionAndRender() {
    setAlert(globalAlert, "");
    const { data } = await supabase.auth.getSession();
    const user = data.session?.user;
    if (!user) {
      profile = null;
      setOnlyView("auth");
      return;
    }
    if (await redirectIfMfaRequired(user.id)) return;

    const { data: prof, error } = await supabase.from("profiles").select("*").eq("id", user.id).maybeSingle<Profile>();
    if (error || !prof) {
      setOnlyView("pending");
      pendingTitle.textContent = "Fant ikke medlemsprofil";
      pendingEmail.textContent = user.email ?? "";
      pendingText.textContent = error
        ? `Kunne ikke hente brukerprofil (${error.message}).`
        : "Brukeren din mangler profil i databasen. Kontakt administrator.";
      return;
    }

    profile = prof;
    if (prof.status !== "approved") {
      setOnlyView("pending");
      pendingEmail.textContent = `${prof.full_name || "Medlem"} (${prof.email})`;
      if (prof.status === "rejected") {
        pendingTitle.textContent = "Kontoen er ikke godkjent";
        pendingText.textContent = "Tilgangen din er avslått eller deaktivert. Ta kontakt med klubben dersom du mener dette er feil.";
      } else {
        pendingTitle.textContent = "Venter på godkjenning";
        pendingText.textContent =
          "Kontoen din venter på godkjenning fra administrator. Når du er godkjent, setter du opp tofaktor-innlogging og får tilgang til forumet.";
      }
      return;
    }

    userSummary.textContent = `${prof.full_name || prof.email}${prof.role === "admin" ? " · Administrator" : ""}`;
    setOnlyView("board");
    await loadThreads();
    await renderRoute();
  }

  // ---------- Routing (?trad=<id>, ?kategori=<filter>) ----------
  function routeThreadId(): string | null {
    const id = new URLSearchParams(location.search).get("trad");
    return id && UUID_RE.test(id) ? id : null;
  }

  function filterFromUrl(): ListFilter {
    const k = new URLSearchParams(location.search).get("kategori");
    return k === "generelt" || k === "arrangementer" || k === "mine" ? k : "alle";
  }

  function listUrl(filter: ListFilter = activeFilter): string {
    return filter === "alle" ? location.pathname : `${location.pathname}?kategori=${filter}`;
  }

  function navigate(url: string) {
    setAlert(globalAlert, "");
    history.pushState(null, "", url);
    renderRoute();
  }

  window.addEventListener("popstate", () => {
    if (profile?.status === "approved") renderRoute();
  });

  async function renderRoute() {
    const id = routeThreadId();
    if (id) {
      await openThread(id);
      return;
    }
    document.title = listTitle;
    activeFilter = filterFromUrl();
    currentThread = null;
    threadView.hidden = true;
    listView.hidden = false;
    renderList();
  }

  // ---------- Thread list ----------
  async function loadThreads() {
    const { data, error } = await supabase
      .from("forum_threads")
      .select("*")
      .order("pinned", { ascending: false })
      .order("last_activity_at", { ascending: false })
      .limit(300);
    if (error) {
      setAlert(globalAlert, friendlyError(error, "Kunne ikke hente forumtråder"), "error");
      threads = [];
      return;
    }
    threads = (data ?? []) as ForumThread[];
  }

  filterBtns.forEach((btn) =>
    btn.addEventListener("click", () => {
      const f = btn.dataset.filter as ListFilter;
      history.replaceState(null, "", listUrl(f));
      activeFilter = f;
      renderList();
    })
  );

  searchInput.addEventListener("input", () => renderList());

  function threadMatches(t: ForumThread, q: string): boolean {
    if (!q) return true;
    return [t.title, t.body, t.author_name, t.event_location ?? ""].some((s) => s.toLowerCase().includes(q));
  }

  function renderList() {
    filterBtns.forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.filter === activeFilter)));
    const q = searchInput.value.trim().toLowerCase();
    let items = threads.filter((t) => threadMatches(t, q));
    if (activeFilter === "mine") items = items.filter((t) => t.user_id === profile?.id);
    else if (activeFilter !== "alle") items = items.filter((t) => t.category === activeFilter);

    groupsEl.replaceChildren();
    emptyEl.hidden = items.length > 0;
    if (!items.length) return;

    if (activeFilter === "arrangementer") {
      const upcoming = items
        .filter((t) => t.event_starts_at && !isPastEvent(t.event_starts_at))
        .sort((a, b) => Date.parse(a.event_starts_at!) - Date.parse(b.event_starts_at!));
      const rest = items.filter((t) => !upcoming.includes(t));
      if (upcoming.length) groupsEl.append(renderGroup("Kommende arrangementer", upcoming));
      if (rest.length) groupsEl.append(renderGroup(upcoming.length ? "Tidligere og uten dato" : "", rest));
      return;
    }
    groupsEl.append(renderGroup("", items));
  }

  function renderGroup(title: string, items: ForumThread[]): HTMLElement {
    const list = el("ul", { className: "fm-thread-list" }, items.map((t) => el("li", {}, [renderThreadRow(t)])));
    return el("section", { className: "fm-group" }, [title ? el("h2", { className: "fm-group-title", text: title }) : null, list]);
  }

  function renderBadge(t: ForumThread): HTMLElement {
    if (t.category === "arrangementer" && t.event_starts_at) {
      const d = new Date(t.event_starts_at);
      return el("span", { className: "fm-badge fm-badge-event", attrs: { "aria-hidden": "true" } }, [
        el("span", { className: "fm-badge-day", text: String(d.getDate()) }),
        el("span", { className: "fm-badge-month", text: d.toLocaleDateString("nb-NO", { month: "short" }).replace(".", "") }),
      ]);
    }
    return el("span", {
      className: "fm-badge",
      text: t.category === "arrangementer" ? "📅" : initials(t.author_name),
      attrs: { "aria-hidden": "true" },
    });
  }

  function renderThreadRow(t: ForumThread): HTMLElement {
    const classes = ["fm-thread"];
    if (t.pinned) classes.push("is-pinned");
    if (t.event_starts_at && isPastEvent(t.event_starts_at)) classes.push("is-past");

    const flags = [t.pinned ? "📌 " : "", t.locked ? "🔒 " : ""].join("");
    const meta = `${CATEGORY_LABELS[t.category]} · ${t.author_name} · ${relativeTime(t.created_at)}`;
    const eventLine =
      t.category === "arrangementer" && (t.event_starts_at || t.event_location)
        ? el("p", {
            className: "fm-meta fm-meta-event",
            text: [t.event_starts_at ? formatEventDate(t.event_starts_at) : "", t.event_location ?? ""].filter(Boolean).join(" · "),
          })
        : null;

    const link = el("a", { className: classes.join(" "), attrs: { href: `?trad=${t.id}` } }, [
      renderBadge(t),
      el("div", { className: "fm-thread-main" }, [
        el("h3", { text: `${flags}${t.title}` }),
        eventLine,
        el("p", { className: "fm-meta", text: meta }),
      ]),
      el("div", { className: "fm-stats" }, [
        el("span", {
          className: "fm-count",
          text: `💬 ${t.reply_count}`,
          attrs: { "aria-label": `${t.reply_count} svar` },
        }),
        el("span", { text: `Aktiv ${relativeTime(t.last_activity_at)}` }),
      ]),
    ]);
    link.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      navigate(`?trad=${t.id}`);
    });
    return link;
  }

  // ---------- Single thread ----------
  backLink.addEventListener("click", (e) => {
    e.preventDefault();
    navigate(listUrl());
  });

  async function openThread(id: string) {
    listView.hidden = true;
    threadView.hidden = false;
    setAlert(replyMsg, "");

    const [threadRes, repliesRes] = await Promise.all([
      supabase.from("forum_threads").select("*").eq("id", id).maybeSingle<ForumThread>(),
      supabase.from("forum_replies").select("*").eq("thread_id", id).order("created_at", { ascending: true }).limit(1000),
    ]);

    if (threadRes.error || !threadRes.data) {
      setAlert(globalAlert, threadRes.error ? friendlyError(threadRes.error, "Kunne ikke hente tråden") : "Tråden finnes ikke lenger.", "error");
      history.replaceState(null, "", listUrl());
      threadView.hidden = true;
      listView.hidden = false;
      renderList();
      return;
    }

    if (currentThread?.id !== id) {
      replyParent = null;
      replyBody.value = "";
    }
    currentThread = threadRes.data;
    currentReplies = (repliesRes.data ?? []) as ForumReply[];
    upsertThreadInCache(currentThread);
    renderThread();
    window.scrollTo({ top: 0 });
  }

  function upsertThreadInCache(t: ForumThread) {
    const idx = threads.findIndex((x) => x.id === t.id);
    if (idx >= 0) threads[idx] = t;
    else threads.unshift(t);
  }

  function renderThread() {
    const t = currentThread;
    if (!t) return;
    document.title = `${t.title} · Forum · Hamar Pistolklubb`;

    threadTags.replaceChildren(
      el("span", { className: `fm-tag fm-tag-${t.category}`, text: CATEGORY_LABELS[t.category] }),
      ...(t.pinned ? [el("span", { className: "fm-tag fm-tag-pinned", text: "📌 Festet" })] : []),
      ...(t.locked ? [el("span", { className: "fm-tag fm-tag-locked", text: "🔒 Låst" })] : [])
    );
    threadTitle.textContent = t.title;
    const edited = t.updated_at && Date.parse(t.updated_at) - Date.parse(t.created_at) > 60_000;
    threadByline.replaceChildren(
      "Av ",
      el("strong", { text: t.author_name }),
      ` · `,
      el("time", { text: relativeTime(t.created_at), attrs: { datetime: t.created_at, title: fullDateTime(t.created_at) } }),
      edited ? ` · redigert ${relativeTime(t.updated_at)}` : ""
    );

    if (t.category === "arrangementer" && (t.event_starts_at || t.event_location)) {
      threadEvent.hidden = false;
      threadEvent.replaceChildren(
        ...(t.event_starts_at ? [el("span", { text: `📅 ${formatEventDate(t.event_starts_at)}` })] : []),
        ...(t.event_location ? [el("span", { text: `📍 ${t.event_location}` })] : [])
      );
    } else {
      threadEvent.hidden = true;
      threadEvent.replaceChildren();
    }

    renderRichText(threadBody, t.body);

    threadActions.replaceChildren();
    if (!t.locked || isAdmin()) {
      threadActions.append(actionBtn("Svar", () => startReply(null)));
    }
    if (canModify(t.user_id)) {
      threadActions.append(actionBtn("Rediger", () => openComposer(t)));
      threadActions.append(actionBtn("Slett tråd", () => deleteThread(t), true));
    }
    if (isAdmin()) {
      threadActions.append(actionBtn(t.pinned ? "Løsne" : "Fest øverst", () => updateFlags(t, { pinned: !t.pinned })));
      threadActions.append(actionBtn(t.locked ? "Lås opp" : "Lås tråd", () => updateFlags(t, { locked: !t.locked })));
    }

    lockedNote.hidden = !t.locked;
    replyForm.hidden = t.locked && !isAdmin();
    renderReplyContext();
    renderReplies();
  }

  function actionBtn(label: string, onClick: () => void, danger = false): HTMLButtonElement {
    const b = el("button", { className: `fm-text-btn${danger ? " is-danger" : ""}`, text: label, attrs: { type: "button" } });
    b.addEventListener("click", onClick);
    return b;
  }

  function renderReplies() {
    const t = currentThread!;
    const count = currentReplies.length;
    repliesHeading.textContent = count === 1 ? "1 svar" : `${count} svar`;
    repliesEl.replaceChildren();
    if (!count) {
      repliesEl.append(el("p", { className: "fm-empty-replies", text: "Ingen svar ennå – bli den første!" }));
      return;
    }

    const byId = new Map(currentReplies.map((r) => [r.id, r]));
    const rootOf = (r: ForumReply): ForumReply => {
      let cur = r;
      const seen = new Set<string>();
      while (cur.parent_id && byId.has(cur.parent_id) && !seen.has(cur.id)) {
        seen.add(cur.id);
        cur = byId.get(cur.parent_id)!;
      }
      return cur;
    };

    // One level of visual nesting: every reply is shown under its top-level ancestor.
    const children = new Map<string, ForumReply[]>();
    const tops: ForumReply[] = [];
    for (const r of currentReplies) {
      const top = rootOf(r);
      if (top.id === r.id) tops.push(r);
      else children.set(top.id, [...(children.get(top.id) ?? []), r]);
    }

    for (const top of tops) {
      repliesEl.append(renderReply(top, false, byId, t));
      for (const child of children.get(top.id) ?? []) repliesEl.append(renderReply(child, true, byId, t));
    }
  }

  function renderReply(r: ForumReply, isChild: boolean, byId: Map<string, ForumReply>, t: ForumThread): HTMLElement {
    const isOp = r.user_id !== null && r.user_id === t.user_id;
    const edited = Date.parse(r.updated_at) - Date.parse(r.created_at) > 60_000;
    const body = el("div", { className: "fm-body" });
    renderRichText(body, r.body);

    const parent = r.parent_id ? byId.get(r.parent_id) : undefined;
    let replyTo: HTMLElement | null = null;
    if (parent) {
      replyTo = el("button", { className: "fm-reply-to", text: `↪ Svar til ${parent.author_name}`, attrs: { type: "button" } });
      replyTo.addEventListener("click", () => highlightReply(parent.id));
    }

    const actions = el("div", { className: "fm-actions" });
    if (!t.locked || isAdmin()) actions.append(actionBtn("Svar", () => startReply(r)));
    if (canModify(r.user_id)) {
      if (profile?.id === r.user_id) actions.append(actionBtn("Rediger", () => editReply(r, body, actions)));
      actions.append(actionBtn("Slett", () => deleteReply(r), true));
    }

    return el("article", { className: `fm-reply${isChild ? " is-child" : ""}`, attrs: { id: `svar-${r.id}` } }, [
      el("span", { className: `fm-avatar${isOp ? " is-op" : ""}`, text: initials(r.author_name), attrs: { "aria-hidden": "true" } }),
      el("div", { className: "fm-reply-main" }, [
        el("div", { className: "fm-reply-head" }, [
          el("strong", { text: r.author_name }),
          isOp ? el("span", { className: "fm-op-label", text: "Trådstarter" }) : null,
          el("time", { text: relativeTime(r.created_at), attrs: { datetime: r.created_at, title: fullDateTime(r.created_at) } }),
          edited ? el("span", { text: "(redigert)" }) : null,
        ]),
        replyTo,
        body,
        actions,
      ]),
    ]);
  }

  function highlightReply(id: string) {
    const node = document.getElementById(`svar-${id}`);
    if (!node) return;
    node.scrollIntoView({ behavior: "smooth", block: "center" });
    node.classList.add("is-highlight");
    setTimeout(() => node.classList.remove("is-highlight"), 1600);
  }

  // ---------- Replying ----------
  function renderReplyContext() {
    replyingTo.hidden = !replyParent;
    replyingToText.textContent = replyParent ? `Svarer til ${replyParent.author_name}` : "";
  }

  function startReply(parent: ForumReply | null) {
    replyParent = parent;
    renderReplyContext();
    replyForm.scrollIntoView({ behavior: "smooth", block: "center" });
    replyBody.focus({ preventScroll: true });
  }

  replyingCancel.addEventListener("click", () => {
    replyParent = null;
    renderReplyContext();
  });

  replyForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!currentThread) return;
    setAlert(replyMsg, "");
    const body = sanitizeMultiline(replyBody.value, 4000);
    if (!body) {
      setAlert(replyMsg, "Skriv noe før du publiserer.", "error");
      replyBody.focus();
      return;
    }
    replySubmit.disabled = true;
    replySubmit.textContent = "Publiserer…";
    const { data, error } = await supabase
      .from("forum_replies")
      .insert({ thread_id: currentThread.id, parent_id: replyParent?.id ?? null, body })
      .select()
      .single<ForumReply>();
    replySubmit.disabled = false;
    replySubmit.textContent = "Publiser svar";
    if (error || !data) {
      setAlert(replyMsg, friendlyError(error, "Kunne ikke publisere svaret"), "error");
      return;
    }
    replyBody.value = "";
    replyParent = null;
    currentReplies.push(data);
    currentThread = {
      ...currentThread,
      reply_count: currentThread.reply_count + 1,
      last_activity_at: data.created_at,
    };
    upsertThreadInCache(currentThread);
    renderThread();
    highlightReply(data.id);
  });

  function editReply(r: ForumReply, bodyEl: HTMLElement, actionsEl: HTMLElement) {
    const textarea = el("textarea", { attrs: { maxlength: "4000", "aria-label": "Rediger svar" } });
    textarea.value = r.body;
    const save = el("button", { className: "button mk-btn-sm", text: "Lagre", attrs: { type: "submit" } });
    const cancel = el("button", { className: "mk-btn-outline mk-btn-sm", text: "Avbryt", attrs: { type: "button" } });
    const form = el("form", { className: "fm-edit-form" }, [textarea, el("div", {}, [save, cancel])]);

    bodyEl.replaceWith(form);
    actionsEl.hidden = true;
    textarea.focus();

    cancel.addEventListener("click", () => renderThread());
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = sanitizeMultiline(textarea.value, 4000);
      if (!body) return;
      save.disabled = true;
      const { data, error } = await supabase
        .from("forum_replies")
        .update({ body })
        .eq("id", r.id)
        .select()
        .single<ForumReply>();
      save.disabled = false;
      if (error || !data) {
        setAlert(replyMsg, friendlyError(error, "Kunne ikke lagre endringen"), "error");
        return;
      }
      currentReplies = currentReplies.map((x) => (x.id === data.id ? data : x));
      renderThread();
    });
  }

  async function deleteReply(r: ForumReply) {
    if (!confirm("Slette dette svaret? Dette kan ikke angres.")) return;
    const { error } = await supabase.from("forum_replies").delete().eq("id", r.id);
    if (error) {
      setAlert(replyMsg, friendlyError(error, "Kunne ikke slette svaret"), "error");
      return;
    }
    currentReplies = currentReplies
      .filter((x) => x.id !== r.id)
      .map((x) => (x.parent_id === r.id ? { ...x, parent_id: null } : x));
    if (replyParent?.id === r.id) replyParent = null;
    if (currentThread) {
      currentThread = { ...currentThread, reply_count: Math.max(0, currentThread.reply_count - 1) };
      upsertThreadInCache(currentThread);
    }
    renderThread();
  }

  // ---------- Thread actions ----------
  async function deleteThread(t: ForumThread) {
    if (!confirm(`Slette tråden «${t.title}» med alle svar? Dette kan ikke angres.`)) return;
    const { error } = await supabase.from("forum_threads").delete().eq("id", t.id);
    if (error) {
      setAlert(globalAlert, friendlyError(error, "Kunne ikke slette tråden"), "error");
      return;
    }
    threads = threads.filter((x) => x.id !== t.id);
    navigate(listUrl());
    setAlert(globalAlert, "Tråden er slettet.", "success");
  }

  async function updateFlags(t: ForumThread, patch: Partial<Pick<ForumThread, "pinned" | "locked">>) {
    const { data, error } = await supabase.from("forum_threads").update(patch).eq("id", t.id).select().single<ForumThread>();
    if (error || !data) {
      setAlert(globalAlert, friendlyError(error, "Kunne ikke oppdatere tråden"), "error");
      return;
    }
    currentThread = data;
    upsertThreadInCache(data);
    threads.sort((a, b) => Number(b.pinned) - Number(a.pinned) || Date.parse(b.last_activity_at) - Date.parse(a.last_activity_at));
    renderThread();
  }

  // ---------- Composer (new / edit thread) ----------
  function syncEventFields() {
    eventFields.hidden = composerCategory.value !== "arrangementer";
  }
  composerCategory.addEventListener("change", syncEventFields);

  function field(name: string) {
    return composerForm.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement;
  }

  function openComposer(existing: ForumThread | null) {
    editingThreadId = existing?.id ?? null;
    lastFocusBeforeModal = document.activeElement as HTMLElement | null;
    composerForm.reset();
    setAlert(composerMsg, "");
    composerHeading.textContent = existing ? "Rediger innlegg" : "Nytt innlegg";
    composerSubmit.textContent = existing ? "Lagre endringer" : "Publiser";

    if (existing) {
      composerCategory.value = existing.category;
      field("title").value = existing.title;
      field("body").value = existing.body;
      field("event_location").value = existing.event_location ?? "";
      if (existing.event_starts_at) {
        const d = new Date(existing.event_starts_at);
        field("event_date").value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        field("event_time").value = hasEventTime(d) ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : "";
      }
    } else {
      composerCategory.value = activeFilter === "arrangementer" ? "arrangementer" : "generelt";
    }
    syncEventFields();
    composerModal.hidden = false;
    document.body.style.overflow = "hidden";
    (field("title") as HTMLInputElement).focus();
  }

  function closeComposer() {
    composerModal.hidden = true;
    document.body.style.overflow = "";
    lastFocusBeforeModal?.focus?.();
  }

  newBtn.addEventListener("click", () => openComposer(null));
  composerModal.querySelectorAll("[data-composer-close]").forEach((n) => n.addEventListener("click", closeComposer));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !composerModal.hidden) closeComposer();
  });

  composerForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    setAlert(composerMsg, "");
    composerForm.querySelectorAll("[aria-invalid='true']").forEach((n) => n.removeAttribute("aria-invalid"));

    const category = composerCategory.value === "arrangementer" ? "arrangementer" : "generelt";
    const title = sanitizeSingleLine(field("title").value, 120);
    const body = sanitizeMultiline(field("body").value, 8000);
    const fail = (name: string, msg: string) => {
      const input = field(name);
      input.setAttribute("aria-invalid", "true");
      input.focus();
      setAlert(composerMsg, msg, "error");
    };

    if (title.length < 3) return fail("title", "Tittelen må være minst 3 tegn.");
    if (body.length < 2) return fail("body", "Skriv litt innhold i innlegget.");

    let event_starts_at: string | null = null;
    let event_location: string | null = null;
    if (category === "arrangementer") {
      const date = field("event_date").value;
      const time = field("event_time").value;
      if (time && !date) return fail("event_date", "Velg dato når du har fylt inn klokkeslett.");
      if (date) {
        const d = new Date(`${date}T${time || "00:00"}`);
        if (Number.isNaN(d.getTime())) return fail("event_date", "Ugyldig dato.");
        event_starts_at = d.toISOString();
      }
      const loc = sanitizeSingleLine(field("event_location").value, 120);
      if (loc && loc.length < 2) return fail("event_location", "Stedet må være minst 2 tegn.");
      event_location = loc || null;
    }

    const payload = { category, title, body, event_starts_at, event_location };
    composerSubmit.disabled = true;
    const query = editingThreadId
      ? supabase.from("forum_threads").update(payload).eq("id", editingThreadId)
      : supabase.from("forum_threads").insert(payload);
    const { data, error } = await query.select().single<ForumThread>();
    composerSubmit.disabled = false;

    if (error || !data) {
      setAlert(composerMsg, friendlyError(error, "Kunne ikke lagre innlegget"), "error");
      return;
    }

    const wasEditing = Boolean(editingThreadId);
    upsertThreadInCache(data);
    if (!wasEditing) threads.sort((a, b) => Number(b.pinned) - Number(a.pinned) || Date.parse(b.last_activity_at) - Date.parse(a.last_activity_at));
    closeComposer();
    if (wasEditing && currentThread?.id === data.id) {
      currentThread = data;
      renderThread();
    } else {
      navigate(`?trad=${data.id}`);
    }
    setAlert(globalAlert, wasEditing ? "Innlegget er oppdatert." : "Innlegget er publisert!", "success");
  });

  // ---------- Boot ----------
  supabase.auth.onAuthStateChange((event) => {
    if (event === "SIGNED_OUT") {
      profile = null;
      setOnlyView("auth");
    }
  });

  refreshSessionAndRender().catch((err) => {
    setOnlyView("auth");
    setAlert(authMsg, `Kunne ikke laste forumet: ${err instanceof Error ? err.message : String(err)}`, "error");
  });
}
