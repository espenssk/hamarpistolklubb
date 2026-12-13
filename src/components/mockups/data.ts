// Shared data for the homepage design mockups (/mockups/1-5).
import { getCollection } from "astro:content";

const base = import.meta.env.BASE_URL;
export const withBase = (path: string) => base + path.replace(/^\//, "");

export const mockups = [
  { slug: "1", name: "Nyhet i hero", blurb: "Dagens forside, men siste nyhet ligger som et kort oppå hero-bildet – synlig før man scroller." },
  { slug: "2", name: "Avisforside", blurb: "Redaksjonelt oppsett: stor hovedsak med ingress, og en kolonne med flere overskrifter ved siden av." },
  { slug: "3", name: "Delt forside", blurb: "Bilde og velkomst til venstre, en nyhetsliste til høyre, snarveier under." },
  { slug: "4", name: "Klubbtavle", blurb: "Flis-/bento-oppsett der nyheter, treningstider, arrangementer og snarveier får hver sin rute." },
  { slug: "5", name: "Sport & presisjon", blurb: "Mørkt og sportslig, med nyhetsticker øverst og nyheter som horisontale kort." },
];

export const proofPoints = [
  { value: "1954", label: "Stiftet" },
  { value: "NSF", label: "Tilsluttet Norges Skytterforbund" },
  { value: "300+", label: "Medlemmer" },
];

// Mirrors the training times on /skytebane.
export const trainingTimes = [
  { day: "Tirsdag", hours: "18:00 – 20:30", note: "Innslipp kl. 18:00 og 19:00" },
  { day: "Lørdag", hours: "13:00 – 16:30", note: "Innslipp kl. 13:00 og 14:00" },
];

export const quickLinks = [
  { href: "/sikkerhetskurs", label: "Sikkerhetskurs", text: "Første steg for nye medlemmer." },
  { href: "/skytebane", label: "Skytebane", text: "Ankerskogen, treningstider og veibeskrivelse." },
  { href: "/vapensoknad", label: "Våpensøknad", text: "Slik får du uttalelse fra klubben." },
];

export const facebookUrl = "https://www.facebook.com/groups/423546947796062";

export async function getLatestNews(count = 6) {
  return (await getCollection("nyheter"))
    .sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf())
    .slice(0, count);
}

export async function getUpcomingEvents(count = 5) {
  const now = Date.now();
  return (await getCollection("terminliste"))
    .filter((event) => event.data.date.valueOf() >= now)
    .sort((a, b) => a.data.date.valueOf() - b.data.date.valueOf())
    .slice(0, count);
}

export const formatDate = (date: Date) =>
  date.toLocaleDateString("no-NO", { day: "numeric", month: "long", year: "numeric" });

export const newsHref = (id: string) => withBase(`/nyheter/${id}/`);
