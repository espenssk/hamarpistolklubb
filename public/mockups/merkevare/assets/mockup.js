/* Felles skript for Hamar Pistolklubb-mockupene.
   Gir nedtrekksmenyer, mobilmeny, søk (lenker til den ekte nettsiden), kalenderfiler med riktig tidssone,
   kalenderabonnement for treningssesongen, «neste trening»-beregning, automatisk skjuling av passerte
   arrangementer, kopier/del-knapper, scroll-animasjoner og mockup-bytteren. */
(() => {
  const BASE = 'https://espenssk.github.io/hamarpistolklubb/';
  const DAYS = ['søndag', 'mandag', 'tirsdag', 'onsdag', 'torsdag', 'fredag', 'lørdag'];
  const MONTHS = ['januar', 'februar', 'mars', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'desember'];
  const MONTHS_SHORT = ['jan', 'feb', 'mar', 'apr', 'mai', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'des'];
  const pad = n => String(n).padStart(2, '0');
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const hm = d => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const LOCATION = 'Ankerskogen svømmehall, Ankerskogvegen 7, 2319 Hamar';

  /* ---------- Treningstider (fra /skytebane): innesesong september–april ---------- */
  const SESSIONS = {
    2: { start: [18, 0], end: [20, 30], entry: ['18:00', '19:00'] },
    6: { start: [13, 0], end: [16, 30], entry: ['13:00', '14:00'] }
  };
  const inSeason = d => d.getMonth() >= 8 || d.getMonth() <= 3;

  function upcomingTrainings(n = 5, now = new Date()) {
    const out = [];
    for (let i = 0; i < 400 && out.length < n; i++) {
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
      const s = SESSIONS[day.getDay()];
      if (!s || !inSeason(day)) continue;
      const start = new Date(day); start.setHours(s.start[0], s.start[1], 0, 0);
      const end = new Date(day); end.setHours(s.end[0], s.end[1], 0, 0);
      if (end <= now) continue;
      out.push({ start, end, entry: s.entry, open: now >= start, inDays: i, offSeason: !inSeason(now) });
    }
    return out;
  }
  const nextTraining = (now = new Date()) => upcomingTrainings(1, now)[0] || null;

  function seasonBounds(now = new Date()) {
    const y = now.getFullYear(), m = now.getMonth();
    const startYear = m >= 8 ? y : m <= 3 ? y - 1 : y;
    return { from: new Date(startYear, 8, 1), to: new Date(startYear + 1, 3, 30, 23, 59, 59) };
  }

  function relDay(d, now = new Date()) {
    const diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 864e5);
    if (diff === 0) return 'i dag';
    if (diff === 1) return 'i morgen';
    return `${DAYS[d.getDay()]} ${d.getDate()}. ${MONTHS[d.getMonth()]}`;
  }

  function countdown(to, now = new Date()) {
    let s = Math.max(0, Math.floor((to - now) / 1000));
    const d = Math.floor(s / 86400); s %= 86400;
    const h = Math.floor(s / 3600); s %= 3600;
    const m = Math.floor(s / 60); s %= 60;
    return { d, h, m, s, text: (d ? d + ' d ' : '') + `${pad(h)}:${pad(m)}:${pad(s)}` };
  }

  function renderTraining() {
    const now = new Date(), n = nextTraining(now);
    if (!n) return;
    const t = n.open ? n.end : n.start, c = countdown(t, now);
    const inDays = n.inDays === 0 ? 'i dag' : n.inDays === 1 ? 'i morgen' : `om ${n.inDays} dager`;
    const values = {
      label: n.open ? 'Trening pågår' : 'Neste trening',
      status: n.open ? 'Åpent nå' : 'Stengt nå',
      when: cap(relDay(n.start, now)),
      whenLower: relDay(n.start, now),
      weekday: cap(DAYS[n.start.getDay()]),
      dow: DAYS[n.start.getDay()].slice(0, 3),
      day: String(n.start.getDate()),
      month: MONTHS_SHORT[n.start.getMonth()],
      monthLong: MONTHS[n.start.getMonth()],
      dateShort: `${pad(n.start.getDate())}.${pad(n.start.getMonth() + 1)}`,
      time: `${hm(n.start)}–${hm(n.end)}`,
      start: hm(n.start),
      end: hm(n.end),
      inDays,
      entry: `Innslipp kl. ${n.entry[0]} og ${n.entry[1]}`,
      short: `${DAYS[n.start.getDay()].slice(0, 3)} ${pad(n.start.getDate())}.${pad(n.start.getMonth() + 1)} kl. ${hm(n.start)}`,
      countdown: n.open ? `til ${hm(n.end)}` : c.text,
      cd: String(c.d), ch: pad(c.h), cm: pad(c.m), cs: pad(c.s),
      line: n.open ? `Åpent nå i Ankerskogen – til kl. ${hm(n.end)}` : `Neste trening: ${relDay(n.start, now)} kl. ${hm(n.start)} · Ankerskogen`,
      bug: n.open ? `til ${hm(n.end)}` : `neste ${DAYS[n.start.getDay()].slice(0, 3)} ${hm(n.start)}`,
      next: n.open ? `Åpent nå – til kl. ${hm(n.end)}` : `Stengt nå · neste trening ${relDay(n.start, now)} kl. ${hm(n.start)}`
    };
    document.querySelectorAll('[data-nt]').forEach(el => { const v = values[el.dataset.nt]; if (v !== undefined && el.textContent !== v) el.textContent = v; });
    document.querySelectorAll('[data-nt-root]').forEach(el => el.classList.toggle('is-open', n.open));
  }

  /* ---------- Kalenderfiler (.ics) med tidssone Europe/Oslo ---------- */
  const VTIMEZONE = ['BEGIN:VTIMEZONE', 'TZID:Europe/Oslo',
    'BEGIN:DAYLIGHT', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'TZNAME:CEST', 'DTSTART:19700329T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
    'BEGIN:STANDARD', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'TZNAME:CET', 'DTSTART:19701025T030000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD',
    'END:VTIMEZONE'];
  const icsUtc = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const icsLocal = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
  const icsDate = d => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  const icsText = s => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');

  function calendar(events, name) {
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Hamar Pistolklubb//Terminliste//NO', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
    if (name) lines.push(`X-WR-CALNAME:${icsText(name)}`, 'X-WR-TIMEZONE:Europe/Oslo');
    if (events.some(e => e.start)) lines.push(...VTIMEZONE);
    const stamp = icsUtc(new Date());
    events.forEach(e => {
      lines.push('BEGIN:VEVENT', `UID:${e.uid}@hamarpistolklubb.no`, `DTSTAMP:${stamp}`);
      if (e.start) {
        lines.push(`DTSTART;TZID=Europe/Oslo:${icsLocal(e.start)}`, `DTEND;TZID=Europe/Oslo:${icsLocal(e.end)}`);
      } else {
        const [y, m, d] = e.date.split('-').map(Number);
        lines.push(`DTSTART;VALUE=DATE:${icsDate(new Date(y, m - 1, d))}`, `DTEND;VALUE=DATE:${icsDate(new Date(y, m - 1, d + 1))}`);
      }
      if (e.rrule) lines.push(`RRULE:${e.rrule}`);
      lines.push(`SUMMARY:${icsText(e.title)}`);
      if (e.location) lines.push(`LOCATION:${icsText(e.location)}`);
      if (e.description) lines.push(`DESCRIPTION:${icsText(e.description)}`);
      lines.push('END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    return 'data:text/calendar;charset=utf-8,' + encodeURIComponent(lines.join('\r\n'));
  }
  const icsHref = e => calendar([{ uid: e.uid || 'arrangement', ...e }]);

  // Hele innesesongen som to ukentlige, gjentakende hendelser (tirsdag og lørdag)
  function seasonCalendar(now = new Date()) {
    const { from, to } = seasonBounds(now);
    const first = now > from ? new Date(now.getFullYear(), now.getMonth(), now.getDate()) : from;
    const events = [[2, 'TU'], [6, 'SA']].map(([wd, byday]) => {
      const s = SESSIONS[wd], day = new Date(first);
      while (day.getDay() !== wd) day.setDate(day.getDate() + 1);
      const start = new Date(day); start.setHours(s.start[0], s.start[1], 0, 0);
      const end = new Date(day); end.setHours(s.end[0], s.end[1], 0, 0);
      return {
        uid: `trening-${byday.toLowerCase()}-${from.getFullYear()}`, title: 'Trening – Hamar Pistolklubb', location: LOCATION,
        description: `Innslipp kl. ${s.entry[0]} og ${s.entry[1]}. Innesesongen varer til 30. april.`,
        start, end, rrule: `FREQ=WEEKLY;BYDAY=${byday};UNTIL=${icsUtc(to)}`
      };
    });
    return calendar(events, 'Hamar Pistolklubb – trening');
  }

  function wireIcs() {
    document.querySelectorAll('a[data-ics]').forEach(a => {
      a.href = icsHref({ date: a.dataset.date, title: a.dataset.title, location: a.dataset.location, uid: a.dataset.uid });
      a.download = (a.dataset.uid || 'arrangement') + '.ics';
    });
    document.querySelectorAll('a[data-ics-training]').forEach(a => {
      const n = nextTraining();
      if (!n) return;
      a.href = calendar([{ uid: 'trening-' + n.start.getTime(), title: 'Trening – Hamar Pistolklubb', location: LOCATION, description: `Innslipp kl. ${n.entry[0]} og ${n.entry[1]}.`, start: n.start, end: n.end }]);
      a.download = 'trening-hamar-pistolklubb.ics';
    });
    document.querySelectorAll('a[data-ics-season]').forEach(a => {
      a.href = seasonCalendar();
      a.download = 'treningstider-hamar-pistolklubb.ics';
    });
  }

  /* ---------- Passerte arrangementer skjules automatisk ---------- */
  function wireEvents() {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    document.querySelectorAll('[data-events]').forEach(list => {
      const scope = list.closest('[data-events-scope]') || list.parentElement;
      const items = [...list.querySelectorAll('[data-event-date]')];
      const past = items.filter(it => {
        const [y, m, d] = it.dataset.eventDate.split('-').map(Number);
        return new Date(y, m - 1, d) < today;
      });
      past.forEach(it => {
        it.classList.add('is-past');
        it.hidden = true;
        it.querySelectorAll('[data-event-status]').forEach(s => { s.textContent = 'Avholdt'; });
        it.querySelectorAll('a[data-ics]').forEach(a => { a.hidden = true; });
      });
      scope.querySelectorAll('[data-events-empty]').forEach(e => { e.hidden = items.length > past.length; });
      scope.querySelectorAll('[data-events-count]').forEach(e => { e.textContent = String(items.length - past.length); });
      scope.querySelectorAll('[data-events-toggle]').forEach(btn => {
        if (!past.length) { btn.hidden = true; return; }
        btn.hidden = false;
        const label = btn.querySelector('[data-toggle-label]') || btn;
        const text = show => show ? 'Skjul tidligere arrangementer' : `Vis tidligere arrangementer (${past.length})`;
        label.textContent = text(false);
        btn.setAttribute('aria-expanded', 'false');
        btn.addEventListener('click', () => {
          const show = btn.getAttribute('aria-expanded') !== 'true';
          past.forEach(it => { it.hidden = !show; });
          btn.setAttribute('aria-expanded', String(show));
          label.textContent = text(show);
        });
      });
    });
  }

  /* ---------- Kopier og del ---------- */
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    return new Promise((resolve, reject) => {
      const t = document.createElement('textarea');
      t.value = text; t.setAttribute('readonly', ''); t.style.position = 'fixed'; t.style.opacity = '0';
      document.body.appendChild(t); t.select();
      try { document.execCommand('copy') ? resolve() : reject(new Error('copy failed')); } catch (e) { reject(e); }
      t.remove();
    });
  }
  function flash(btn, msg) {
    const label = btn.querySelector('[data-copy-label]') || btn, before = label.textContent;
    label.textContent = msg;
    btn.classList.add('is-copied');
    setTimeout(() => { label.textContent = before; btn.classList.remove('is-copied'); }, 1800);
  }
  function wireCopyShare() {
    document.querySelectorAll('[data-copy]').forEach(b => b.addEventListener('click', () => {
      copyText(b.dataset.copy).then(() => flash(b, b.dataset.copied || 'Kopiert!')).catch(() => flash(b, 'Kunne ikke kopiere'));
    }));
    document.querySelectorAll('[data-share]').forEach(b => b.addEventListener('click', async () => {
      const data = { title: b.dataset.shareTitle || document.title, url: b.dataset.share || location.href };
      if (navigator.share) { try { await navigator.share(data); } catch (e) { /* avbrutt */ } return; }
      copyText(data.url).then(() => flash(b, 'Lenke kopiert!')).catch(() => {});
    }));
  }

  /* ---------- Nedtrekksmenyer og mobilmeny ---------- */
  function wireMenus() {
    const dropdowns = [...document.querySelectorAll('[data-dropdown]')];
    const closeAll = except => dropdowns.forEach(dd => {
      if (dd === except) return;
      dd.classList.remove('is-open');
      dd.querySelector('button')?.setAttribute('aria-expanded', 'false');
    });
    dropdowns.forEach(dd => {
      const btn = dd.querySelector('button');
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const open = !dd.classList.contains('is-open');
        closeAll(dd);
        dd.classList.toggle('is-open', open);
        btn.setAttribute('aria-expanded', String(open));
      });
    });
    document.addEventListener('click', e => { if (!e.target.closest('[data-dropdown]')) closeAll(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAll(); });

    document.querySelectorAll('[data-nav-toggle]').forEach(btn => {
      const nav = document.getElementById(btn.getAttribute('aria-controls'));
      if (!nav) return;
      const setOpen = open => {
        nav.classList.toggle('is-open', open);
        btn.setAttribute('aria-expanded', String(open));
        document.documentElement.classList.toggle('nav-open', open);
      };
      btn.addEventListener('click', e => {
        e.stopPropagation();
        setOpen(!nav.classList.contains('is-open'));
      });
      nav.querySelectorAll('a').forEach(a => a.addEventListener('click', () => setOpen(false)));
      document.addEventListener('click', e => {
        if (nav.classList.contains('is-open') && !nav.contains(e.target) && !btn.contains(e.target)) setOpen(false);
      });
      document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && nav.classList.contains('is-open')) { setOpen(false); btn.focus(); }
      });
    });
  }

  /* ---------- Søk ---------- */
  const NEWS = [
    ['Velkommen til vår nye hjemmeside', 'nyheter/ny-hjemmeside/', 'Klubben har fått ny nettside med oppdatert informasjon om banetider og arrangementer.', 'info 2026'],
    ['Årsmøte 2026', 'nyheter/arsmote-2026/', 'Referat fra årsmøtet på Myklegard, med lenker til protokoll, regnskap, lovnorm og saksdokumenter.', 'årsmøte protokoll'],
    ['Vaktliste høsten 2024 våren 2025', 'nyheter/vaktliste-hosten-2024-varen-2025/', 'Oppdatert vaktliste for innesesongen 2024–2025 i Ankerskogen.', 'vaktliste vakt'],
    ['Vaktliste høsten 2023 våren 2024', 'nyheter/vaktliste-hosten-2023-varen-2024/', 'Oppdatert vaktliste for treningene i Ankerskogen høsten 2023 og våren 2024.', 'vaktliste vakt'],
    ['Manglende medlemskontingent', 'nyheter/manglende-medlemskontingent/', 'Hva kan et idrettslag gjøre når medlemmer ikke betaler?', 'kontingent betaling info'],
    ['Flügger-andelen', 'nyheter/flugger-andelen/', 'Medlemmer, venner og familie får 20 % rabatt hos Flügger – og klubben får bonusstøtte.', 'medlemsfordel rabatt maling']
  ];
  const PAGES = [
    ['Skytebane – Ankerskogen', 'skytebane', 'Innendørsbanen i kjelleren på Ankerskogen svømmehall. 10 standplasser, Megalink-skiver og trening tirsdag og lørdag.', 'bane treningstider tirsdag lørdag innslipp megalink luftpistol'],
    ['Sikkerhetskurs', 'sikkerhetskurs', 'Våpenhåndtering, lover og regler og praktisk skyting. Én lørdag + fire treninger. Kursavgift kr 2 000.', 'kurs nybegynner pris påmelding ny'],
    ['Våpensøknad', 'vapensoknad', 'Dette kreves før du kan søke om eget våpen – og hvordan du får uttalelse fra klubben.', 'våpen søknad politiet uttalelse krav'],
    ['Terminliste', 'terminliste', 'Klubbens arrangementer, NSF-terminliste, SkytterAdmin og RUBIC.', 'stevner arrangement kalender skytteradmin rubic'],
    ['Kontakt oss', 'kontakt', 'Spørsmål om medlemskap, sikkerhetskurs, banetider, utleie av bane eller våpensøknad? Send oss en melding.', 'kontakt e-post melding utleie leie'],
    ['Om klubben', 'om-klubben', 'Stiftet i 1954 som Hamar IL, pistolgruppa. Styret og klubbens historie.', 'historie styret 1954 leder feltstevner'],
    ['Styreinfo', 'styreinfo', 'Referater fra styremøter, årsmøteprotokoller og klubbens lover.', 'styret referat årsmøte lover'],
    ['Nyheter', 'nyheter', 'Alle nyheter fra Hamar Pistolklubb.', 'nyheter arkiv'],
    ...NEWS
  ].map(([t, u, x, k]) => ({ t, u: BASE + u, x, k }));

  const escHtml = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const mark = (text, words) => {
    let out = escHtml(text);
    words.forEach(w => { if (w) out = out.replace(new RegExp(`(${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi'), '<mark>$1</mark>'); });
    return out;
  };

  function wireSearch() {
    if (!document.querySelector('[data-search-open]')) return;
    const style = document.createElement('style');
    style.textContent = `
      .search-dialog{position:fixed;inset:0;z-index:1000;display:flex;justify-content:center;align-items:flex-start;padding:min(10vh,72px) 16px calc(16px + env(safe-area-inset-bottom))}
      .search-dialog[hidden]{display:none}
      .search-backdrop{position:absolute;inset:0;background:var(--sd-backdrop,rgba(10,14,20,.55));-webkit-backdrop-filter:blur(3px);backdrop-filter:blur(3px)}
      .search-panel{position:relative;width:min(620px,100%);max-height:min(76dvh,560px);display:flex;flex-direction:column;background:var(--sd-bg,#fff);color:var(--sd-text,#1f2421);border-radius:var(--sd-radius,14px);box-shadow:0 30px 80px rgba(0,0,0,.35);overflow:hidden;border:var(--sd-border,0);font-family:var(--sd-font,inherit)}
      .search-field{display:flex;align-items:center;gap:10px;padding:12px 14px 12px 16px;border-bottom:1px solid var(--sd-line,rgba(0,0,0,.08))}
      .search-field > svg{width:20px;height:20px;flex:none;opacity:.6}
      .search-field input{flex:1;min-width:0;border:0;outline:0;background:transparent;color:inherit;font:inherit;font-size:max(16px,1.02rem)}
      .search-close-btn{appearance:none;width:38px;height:38px;border-radius:8px;border:1px solid var(--sd-line,rgba(0,0,0,.14));background:transparent;color:inherit;font-size:1.25rem;line-height:1;display:inline-grid;place-items:center;cursor:pointer;flex:none}
      .search-close-btn:hover{background:var(--sd-hover,rgba(14,116,144,.08))}
      .search-panel kbd{font:600 .72rem/1 ui-monospace,Menlo,monospace;padding:.35em .5em;border-radius:6px;border:1px solid var(--sd-line,rgba(0,0,0,.14));opacity:.8}
      .search-results{list-style:none;margin:0;padding:8px;overflow:auto;-webkit-overflow-scrolling:touch}
      .search-results a{display:block;padding:11px 12px;border-radius:calc(var(--sd-radius,14px) - 6px);text-decoration:none;color:inherit}
      .search-results a:hover,.search-results a.is-active{background:var(--sd-hover,rgba(14,116,144,.08))}
      .search-results b{display:block;color:var(--sd-accent,#0e7490);font-weight:600}
      .search-results small{display:block;font-size:.86rem;opacity:.75;margin-top:2px;line-height:1.4}
      .search-results mark{background:var(--sd-mark,rgba(212,160,23,.35));color:inherit;border-radius:2px}
      .search-empty,.search-hint{margin:0;padding:12px 18px;font-size:.85rem;opacity:.75}
      .search-hint{border-top:1px solid var(--sd-line,rgba(0,0,0,.08));display:flex;gap:6px;align-items:center;flex-wrap:wrap}
      @media (max-width:640px){
        .search-dialog{padding:max(12px,env(safe-area-inset-top)) 12px 12px}
        .search-field kbd,.search-hint{display:none}
      }`;
    document.head.appendChild(style);

    const dlg = document.createElement('div');
    dlg.className = 'search-dialog';
    dlg.id = 'search-dialog';
    dlg.hidden = true;
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-modal', 'true');
    dlg.setAttribute('aria-label', 'Søk på nettsiden');
    dlg.innerHTML = `<div class="search-backdrop" data-search-close></div>
      <div class="search-panel">
        <div class="search-field"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
          <input type="search" id="search-input" placeholder="Søk etter nyheter, kurs, banetider …" autocomplete="off" aria-label="Søk på nettsiden" aria-controls="search-results"><kbd>Esc</kbd><button type="button" class="search-close-btn" data-search-close aria-label="Lukk søk">&times;</button></div>
        <ul class="search-results" id="search-results"></ul>
        <p class="search-empty" id="search-empty" hidden>Ingen treff. Prøv for eksempel «kurs», «treningstider» eller «våpensøknad».</p>
        <p class="search-hint">Snarvei: <kbd>/</kbd> eller <kbd>⌘</kbd><kbd>K</kbd> · Resultatene åpner den ekte nettsiden</p>
      </div>`;
    document.body.appendChild(dlg);

    const input = dlg.querySelector('#search-input'), list = dlg.querySelector('#search-results'), empty = dlg.querySelector('#search-empty');
    let lastFocus = null, active = -1;

    const render = () => {
      const words = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const hits = words.length
        ? PAGES.filter(p => words.every(w => (p.t + ' ' + p.x + ' ' + p.k).toLowerCase().includes(w)))
        : PAGES.slice(0, 6);
      list.innerHTML = hits.slice(0, 8).map(p => `<li><a href="${p.u}" target="_blank" rel="noopener"><b>${mark(p.t, words)}</b><small>${mark(p.x, words)}</small></a></li>`).join('');
      empty.hidden = hits.length > 0;
      active = -1;
    };
    const open = () => {
      lastFocus = document.activeElement;
      dlg.hidden = false;
      input.value = '';
      render();
      requestAnimationFrame(() => input.focus());
    };
    const close = () => { dlg.hidden = true; lastFocus?.focus?.(); };

    document.querySelectorAll('[data-search-open]').forEach(b => b.addEventListener('click', open));
    dlg.querySelectorAll('[data-search-close]').forEach(b => b.addEventListener('click', close));
    input.addEventListener('input', render);
    input.addEventListener('keydown', e => {
      const links = [...list.querySelectorAll('a')];
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + links.length) % links.length;
        links.forEach((l, i) => l.classList.toggle('is-active', i === active));
        links[active]?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && links.length) {
        e.preventDefault();
        (links[active] || links[0]).click();
      }
    });
    document.addEventListener('keydown', e => {
      const typing = /input|textarea|select/i.test(document.activeElement?.tagName || '');
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        dlg.hidden ? open() : close();
      } else if (e.key === 'Escape' && !dlg.hidden) {
        close();
      }
    });
  }

  /* ---------- Lenker til den ekte nettsiden åpnes i ny fane ---------- */
  function wireExternal() {
    document.querySelectorAll('a[href^="http"]').forEach(a => {
      if (!a.target) { a.target = '_blank'; a.rel = 'noopener'; }
    });
  }

  /* ---------- Scroll-animasjoner ---------- */
  function wireReveal() {
    const els = document.querySelectorAll('.reveal');
    if (!('IntersectionObserver' in window)) { els.forEach(el => el.classList.add('in')); return; }
    const io = new IntersectionObserver(entries => entries.forEach(e => {
      if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    }), { threshold: 0.12 });
    els.forEach(el => {
      const sibs = [...el.parentElement.children].filter(c => c.classList.contains('reveal'));
      if (sibs.length > 1) el.style.animationDelay = sibs.indexOf(el) * 80 + 'ms';
      io.observe(el);
    });
  }

  /* ---------- Mockup-bytter ---------- */
  const MOCKS = [
    ['02-merkevare.html', '02 Merkevare'],
    ['02a-merkevare-rotator.html', '02A Rotator'],
    ['02b-merkevare-feed.html', '02B Panel'],
    ['02c-merkevare-forhandsvisning.html', '02C Forhåndsvisning'],
    ['02d-merkevare-dokk.html', '02D Dokk'],
    ['02e-merkevare-oppslag.html', '02E Hurtigleser'],
    ['11-avis.html', '11 Avis']
  ];
  function wireSwitcher() {
    if (document.body.hasAttribute('data-no-switcher') || location.search.includes('noswitch')) return;
    const here = decodeURIComponent(location.pathname.split('/').pop()) || 'index.html';
    const inMerkevare = /\/mockups\/merkevare(\/|$)/.test(location.pathname);
    const inMockups = /\/mockups(\/|$)/.test(location.pathname);
    const origHref = inMerkevare ? '../../' : inMockups ? '../' : BASE;
    const hubLink = inMerkevare ? `<a href="../" title="Alle mockup-serier">← Serier</a><span class="mk-sep" aria-hidden="true"></span>` : '';
    const nav = document.createElement('nav');
    nav.className = 'mk-switch';
    nav.setAttribute('aria-label', 'Bytt forslag');
    nav.innerHTML =
      hubLink +
      `<a class="mk-home" href="index.html" title="Oversikt"${here === 'index.html' ? ' aria-current="page"' : ''}>◎<span> Oversikt</span></a>` +
      '<span class="mk-sep" aria-hidden="true"></span>' +
      MOCKS.map(([f, name]) => `<a href="${f}" title="${name}"${f === here ? ' aria-current="page"' : ''}>${name}</a>`).join('') +
      `<span class="mk-sep" aria-hidden="true"></span><a href="${origHref}" title="Åpne dagens nettside">Dagens side</a>`;
    const style = document.createElement('style');
    style.textContent = `.mk-switch{position:fixed;left:50%;bottom:max(10px,calc(8px + env(safe-area-inset-bottom)));transform:translateX(-50%);z-index:900;display:flex;gap:3px;align-items:center;padding:5px;border-radius:999px;background:rgba(17,17,17,.9);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px);box-shadow:0 10px 30px rgba(0,0,0,.3);font:600 13px/1 system-ui,-apple-system,"Segoe UI",sans-serif;max-width:calc(100vw - 16px);overflow-x:auto;-webkit-overflow-scrolling:touch;touch-action:pan-x;scrollbar-width:none}
      .mk-switch::-webkit-scrollbar{display:none}
      .mk-switch a,.mk-switch .mk-sep{flex:none}
      .mk-switch a{color:#fff;text-decoration:none;min-height:36px;min-width:38px;display:inline-flex;align-items:center;justify-content:center;border-radius:999px;padding:0 12px;opacity:.82;white-space:nowrap}
      .mk-switch a:hover{opacity:1;background:rgba(255,255,255,.14)}
      .mk-switch a[aria-current]{background:#fff;color:#111;opacity:1}
      .mk-switch .mk-sep{width:1px;height:18px;background:rgba(255,255,255,.25);margin:0 2px}
      @media (max-width:520px){.mk-switch a{min-height:36px;padding:0 11px;font-size:12.5px}.mk-switch .mk-home span{display:none}}
      @media print{.mk-switch{display:none}}`;
    document.head.appendChild(style);
    document.body.appendChild(nav);
    requestAnimationFrame(() => {
      const cur = nav.querySelector('[aria-current]');
      if (cur && nav.scrollWidth > nav.clientWidth) {
        nav.scrollLeft = cur.offsetLeft - nav.clientWidth / 2 + cur.offsetWidth / 2;
      }
    });
  }

  window.HPK = { BASE, DAYS, MONTHS, MONTHS_SHORT, LOCATION, pad, cap, hm, nextTraining, upcomingTrainings, seasonBounds, relDay, countdown, icsHref, calendar, seasonCalendar, renderTraining, copyText };

  const init = () => {
    document.head.insertAdjacentHTML('beforeend', '<style>[hidden]{display:none!important}</style>');
    wireMenus();
    wireSearch();
    wireIcs();
    wireEvents();
    wireCopyShare();
    wireExternal();
    wireReveal();
    wireSwitcher();
    renderTraining();
    if (document.querySelector('[data-nt="countdown"],[data-nt="cs"]')) setInterval(renderTraining, 1000);
    else setInterval(renderTraining, 30000);
  };
  document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', init) : init();
})();
